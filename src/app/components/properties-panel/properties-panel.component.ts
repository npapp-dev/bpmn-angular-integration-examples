/**
 * Enhanced Properties Panel Component
 * Displays and manages comprehensive BPMN element properties with validation
 */

import {
  Component,
  OnInit,
  ElementRef,
  ViewChild,
  ChangeDetectorRef,
  DestroyRef,
  NgZone,
  Input,
  Output,
  EventEmitter,
  inject
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import {
  CustomPropertiesService,
  EnhancedElementProperties,
  PropertyGroup
} from '../../services/custom-properties.service';
import {
  PropertyDefinition,
  PropertyValidationResult,
  BpmnElementType,
  PropertyType
} from '../../models/bpmn-elements.model';
import { ValidationService } from '../../services/validation.service';
import { BpmnService } from '../../services/bpmn.service';
import { DiagramStateService } from '../../services/diagram-state.service';
import { LoggerService } from '../../services/logger.service';
import { PropertyInputComponent } from '../property-inputs/property-input.component';

export interface PropertyChangeEvent {
  elementId: string;
  propertyId: string;
  oldValue: any;
  newValue: any;
}

@Component({
  selector: 'app-properties-panel',
  templateUrl: './properties-panel.component.html',
  styleUrls: ['./properties-panel.component.css'],
  imports: [FormsModule, PropertyInputComponent]
})
export class PropertiesPanelComponent implements OnInit {
  @ViewChild('propertiesContainer', { static: true }) propertiesContainer!: ElementRef;
  @Input() selectedElementId: string | null = null;
  @Output() propertyChanged = new EventEmitter<PropertyChangeEvent>();

  currentElement: EnhancedElementProperties | null = null;
  propertyGroups: PropertyGroup[] = [];
  validationResult: PropertyValidationResult | null = null;
  isLoading: boolean = false;
  searchTerm: string = '';
  activeTab: 'properties' | 'validation' | 'preview' = 'properties';

  private readonly customPropertiesService = inject(CustomPropertiesService);
  private readonly validationService = inject(ValidationService);
  private readonly bpmnService = inject(BpmnService);
  private readonly diagramStateService = inject(DiagramStateService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly logger = inject(LoggerService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);

  ngOnInit(): void {
    this.customPropertiesService.getSelectedElementProperties()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(elementProps => {
        this.logger.debug('Properties panel: Element properties received', elementProps);
        this.currentElement = elementProps || null;
        if (this.currentElement) {
          this.logger.debug('Current element:', {
            elementId: this.currentElement.elementId,
            elementType: this.currentElement.elementType,
            propertiesCount: Object.keys(this.currentElement.properties).length,
            hasSchema: !!this.currentElement.schema,
            schemaPropertiesCount: this.currentElement.schema?.properties?.length || 0
          });
        }
        this.updatePropertyGroups();
        this.updateValidationResult();
        this.cdr.detectChanges();
      });

    this.validationService.getValidationResults$()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(validationMap => {
        if (this.currentElement) {
          const result = validationMap.get(this.currentElement.elementId);
          if (result) {
            this.validationResult = result;
            this.cdr.detectChanges();
          }
        }
      });

    this.attachPropertiesPanel();
  }

  private updatePropertyGroups(): void {
    if (!this.currentElement) {
      this.propertyGroups = [];
      return;
    }

    this.propertyGroups = this.customPropertiesService.getPropertyGroups(this.currentElement.elementId);
    
    this.logger.debug('Property groups updated:', this.propertyGroups.map(g => ({
      id: g.id,
      label: g.label,
      propertyCount: g.properties.length,
      isExpanded: g.isExpanded
    })));
    
    // Apply search filter if active
    if (this.searchTerm.trim()) {
      this.applySearchFilter();
    }
  }

  private updateValidationResult(): void {
    if (!this.currentElement) {
      this.validationResult = null;
      return;
    }

    this.validationResult = this.validationService.getValidationResults(this.currentElement.elementId) || null;
  }

  reattachPanel(): void {
    this.attachPropertiesPanel();
  }

  private attachPropertiesPanel(): void {
    const container = this.propertiesContainer?.nativeElement;
    if (!container) {
      this.logger.warn('Properties container not available');
      return;
    }

    const modeler = this.bpmnService.getModeler();
    if (!modeler) {
      this.logger.warn('Modeler not available for properties panel');
      return;
    }

    try {
      const propertiesPanel = (modeler as any).get('propertiesPanel');
      if (propertiesPanel && propertiesPanel.attachTo) {
        this.zone.runOutsideAngular(() => propertiesPanel.attachTo(container));
        this.logger.debug('Properties panel attached successfully');
      }
    } catch (error) {
      this.logger.error('Error attaching properties panel:', error);
    }
  }

  // Property value change handlers
  onPropertyValueChange(propertyId: string, newValue: any): void {
    if (!this.currentElement) return;

    const oldValue = this.currentElement.properties[propertyId];
    
    this.logger.debug(`Property value change: ${propertyId}`, { oldValue, newValue, type: typeof newValue });
    
    // Update the property in the service
    this.customPropertiesService.setProperty(this.currentElement.elementId, propertyId, newValue);
    
    // Apply to BPMN element if it affects the model
    this.applyPropertyToBpmnElement(propertyId, newValue);
    
    // Update currentElement to reflect the change immediately
    this.currentElement = {
      ...this.currentElement,
      properties: {
        ...this.currentElement.properties,
        [propertyId]: newValue
      }
    };
    
    // Force change detection to update the UI
    this.cdr.detectChanges();
    
    // Emit change event
    this.propertyChanged.emit({
      elementId: this.currentElement.elementId,
      propertyId,
      oldValue,
      newValue
    });

    // Apply business rules
    this.customPropertiesService.applyBusinessRules(this.currentElement.elementId);
  }

  onPropertyValidationChange(propertyId: string, validation: { isValid: boolean; errors: string[] }): void {
    // Handle individual property validation updates
    this.logger.debug(`Property ${propertyId} validation:`, validation);
  }

  private applyPropertyToBpmnElement(propertyId: string, value: any): void {
    const modeler = this.bpmnService.getModeler();
    if (!modeler || !this.currentElement) return;

    try {
      const elementRegistry = (modeler as any).get('elementRegistry');
      const modeling = (modeler as any).get('modeling');
      
      const element = elementRegistry.get(this.currentElement.elementId);
      if (!element) return;

      // Apply specific properties to BPMN model
      switch (propertyId) {
        case 'id':
          modeling.updateProperties(element, { id: value });
          break;
        case 'name':
          modeling.updateProperties(element, { name: value });
          break;
        case 'documentation':
          // Handle documentation property
          const documentation = value ? [{ text: value }] : [];
          modeling.updateProperties(element, { documentation });
          break;
        default:
          // For custom properties, add to extension elements
          // Find the property definition to get the type
          const propertyDef = this.propertyGroups
            .flatMap(g => g.properties)
            .find(p => p.name === propertyId);
          const propertyType = propertyDef?.type || PropertyType.TEXT;
          this.updateCustomProperty(element, propertyId, value, propertyType);
          break;
      }
    } catch (error) {
      this.logger.error('Error applying property to BPMN element:', error);
    }
  }

  private updateCustomProperty(element: any, propertyId: string, value: any, propertyType: PropertyType): void {
    const modeler = this.bpmnService.getModeler();
    if (!modeler) return;

    try {
      const modeling = (modeler as any).get('modeling');
      const moddle = (modeler as any).get('moddle');
      
      let extensionElements = element.businessObject?.extensionElements;
      let customProperties: any = null;
      
      // Find existing custom properties
      if (extensionElements) {
        customProperties = extensionElements.values?.find((ext: any) => ext.$type === 'custom:Properties');
      }
      
      // Create extension elements if they don't exist
      if (!extensionElements) {
        extensionElements = moddle.create('bpmn:ExtensionElements');
      }
      
      // Create custom properties container if it doesn't exist
      if (!customProperties) {
        customProperties = moddle.create('custom:Properties');
        customProperties.properties = [];
        
        if (!extensionElements.values) {
          extensionElements.values = [];
        }
        extensionElements.values.push(customProperties);
      }
      
      // Ensure properties array exists
      if (!customProperties.properties) {
        customProperties.properties = [];
      }
      
      // Find existing property or create new one
      let property = customProperties.properties.find((prop: any) => prop.name === propertyId);
      
      if (!property) {
        property = moddle.create('custom:Property');
        property.name = propertyId;
        customProperties.properties.push(property);
      }
      
      // Convert value to string for storage (matching original implementation)
      let stringValue = '';
      if (value !== null && value !== undefined) {
        if (propertyType === PropertyType.BOOLEAN) {
          stringValue = value.toString();
        } else if (propertyType === PropertyType.MULTI_SELECT && Array.isArray(value)) {
          stringValue = value.join(',');
        } else if (typeof value === 'object') {
          stringValue = JSON.stringify(value);
        } else {
          stringValue = value.toString();
        }
      }
      
      property.value = stringValue;
      property.type = propertyType; // Set the property type (important for proper saving/loading)
      
      // Update the element - this is critical for the property to be included in exported XML/JSON
      modeling.updateProperties(element, {
        extensionElements: extensionElements
      });
      
      this.logger.debug(`Updated custom property ${propertyId} (${propertyType}) to ${stringValue} for element ${element.id}`);
    } catch (error) {
      this.logger.error('Error updating custom property:', error);
    }
  }

  // UI interaction methods
  toggleGroup(group: PropertyGroup): void {
    group.isExpanded = !group.isExpanded;
  }

  onSearchChange(term: string): void {
    this.searchTerm = term;
    this.updatePropertyGroups();
  }

  private applySearchFilter(): void {
    if (!this.searchTerm.trim()) {
      return;
    }

    const searchLower = this.searchTerm.trim().toLowerCase();
    this.propertyGroups = this.propertyGroups.map(group => ({
      ...group,
      properties: group.properties.filter(prop => 
        prop.label.toLowerCase().includes(searchLower) ||
        prop.description?.toLowerCase().includes(searchLower) ||
        prop.name.toLowerCase().includes(searchLower)
      )
    })).filter(group => group.properties.length > 0);
  }

  setActiveTab(tab: 'properties' | 'validation' | 'preview'): void {
    this.activeTab = tab;
  }

  // Validation helpers
  getValidationErrorsForProperty(propertyId: string): string[] {
    if (!this.validationResult) return [];
    return this.validationResult.errors
      .filter(error => error.propertyId === propertyId)
      .map(error => error.message);
  }

  getValidationWarningsForProperty(propertyId: string): string[] {
    if (!this.validationResult) return [];
    return this.validationResult.warnings
      .filter(warning => warning.propertyId === propertyId)
      .map(warning => warning.message);
  }

  hasValidationIssues(): boolean {
    return !!(this.validationResult && 
      (this.validationResult.errors.length > 0 || this.validationResult.warnings.length > 0));
  }

  getValidationSummary(): string {
    if (!this.validationResult) return '';
    
    const errorCount = this.validationResult.errors.length;
    const warningCount = this.validationResult.warnings.length;
    
    if (errorCount === 0 && warningCount === 0) {
      return 'All properties are valid';
    }
    
    const parts: string[] = [];
    if (errorCount > 0) {
      parts.push(`${errorCount} error${errorCount > 1 ? 's' : ''}`);
    }
    if (warningCount > 0) {
      parts.push(`${warningCount} warning${warningCount > 1 ? 's' : ''}`);
    }
    
    return parts.join(', ');
  }

  // Element type helpers
  getElementTypeDisplayName(): string {
    return this.currentElement?.schema?.displayName || 'Unknown Element';
  }

  getElementTypeIcon(): string {
    return this.currentElement?.schema?.icon || '📋';
  }

  getElementTypeDescription(): string {
    return this.currentElement?.schema?.description || '';
  }

  // Utility methods
  isPropertyVisible(property: PropertyDefinition): boolean {
    if (!this.currentElement) return false;

    // Check conditional visibility
    if (property.conditional) {
      const dependentValue = this.currentElement.properties[property.conditional.dependsOn];
      return property.conditional.values.includes(dependentValue);
    }

    return property.visible !== false;
  }

  isPropertyReadonly(property: PropertyDefinition): boolean {
    return property.readonly || this.currentElement?.isReadonly || false;
  }

  exportProperties(): void {
    if (!this.currentElement) return;
    
    const exported = this.customPropertiesService.exportElementProperties(this.currentElement.elementId);
    if (exported) {
      const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${this.currentElement.elementId}_properties.json`;
      a.click();
      URL.revokeObjectURL(url);
    }
  }

  // Debug helpers (can be removed in production)
  logCurrentState(): void {
    this.logger.debug('Current Element:', this.currentElement);
    this.logger.debug('Property Groups:', this.propertyGroups);
    this.logger.debug('Validation Result:', this.validationResult);
  }
}
