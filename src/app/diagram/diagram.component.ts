import { Component, OnInit, AfterViewInit, ViewChild, DestroyRef, ChangeDetectorRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { defer } from 'rxjs';
import { BpmnService, DiagramStateService, CustomPropertiesService, FileService, LoggerService } from '../services';
import {
  DiagramEditorComponent,
  PropertiesPanelComponent,
  DiagramToolbarComponent,
  DiagramStatusComponent
} from '../components';
import {
  PropertyChangeEvent,
  ToolbarAction,
  ValidationInfo
} from '../components';

@Component({
  selector: 'app-diagram',
  templateUrl: 'diagram.component.html',
  styleUrls: [
    'diagram.component.css'
  ],
  imports: [
    DiagramEditorComponent,
    PropertiesPanelComponent,
    DiagramToolbarComponent,
    DiagramStatusComponent
  ],
  providers: [BpmnService]
})
export class DiagramComponent implements OnInit, AfterViewInit {

  @ViewChild('diagramEditor') diagramEditor!: DiagramEditorComponent;
  @ViewChild('propertiesPanel') propertiesPanel!: PropertiesPanelComponent;
  @ViewChild('diagramToolbar') diagramToolbar!: DiagramToolbarComponent;
  @ViewChild('diagramStatus') diagramStatus!: DiagramStatusComponent;

  isReady = false;
  isLoading = true;
  currentZoom = 100;
  get canUndo(): boolean {
    return this.bpmnService.canUndo();
  }

  get canRedo(): boolean {
    return this.bpmnService.canRedo();
  }

  // Properties drawer: open by default on tablet/desktop, closed on phones
  propertiesOpen = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(min-width: 768px)').matches
    : true;

  private readonly bpmnService = inject(BpmnService);
  private readonly diagramStateService = inject(DiagramStateService);
  private readonly customPropertiesService = inject(CustomPropertiesService);
  private readonly fileService = inject(FileService);
  private readonly logger = inject(LoggerService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly cdr = inject(ChangeDetectorRef);

  ngOnInit(): void {
    this.setupSubscriptions();
  }

  ngAfterViewInit(): void {
    void this.initializeBpmnModeler();
  }

  /**
   * Initializes the BPMN modeler with proper configuration.
   * Async because `createModeler` lazy-loads bpmn-js on first call.
   */
  private async initializeBpmnModeler(): Promise<void> {
    // Get the DOM elements from child components
    const diagramContainer = this.diagramEditor?.diagramContainer?.nativeElement;
    const propertiesContainer = this.propertiesPanel?.propertiesContainer?.nativeElement;

    if (!diagramContainer) {
      this.logger.error('Diagram container not available');
      this.isLoading = false;
      this.onEditorError(new Error('Diagram container not available'));
      return;
    }

    try {
      await this.bpmnService.createModeler({
        container: diagramContainer,
        propertiesPanel: propertiesContainer ? { parent: propertiesContainer } : undefined
      });
      if (this.destroyRef.destroyed) return;

      this.bpmnService.attachModeler(diagramContainer, propertiesContainer);
      // Include the initial import (and failures) in the event stream.
      this.setupBpmnEventListeners();

      const defaultXML = this.bpmnService.getDefaultXML();
      this.bpmnService.importXML(defaultXML)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: () => {
            this.customPropertiesService.clearAllProperties();
            this.diagramStateService.setSelectedElement(null);
            this.diagramStateService.setDiagramLoaded(defaultXML, 'Default Diagram');
            this.isReady = true;
            this.isLoading = false;
            this.diagramEditor.isInitialized = true;
            this.diagramEditor.ready.emit();
            if (typeof window !== 'undefined' && window.innerWidth < 768) {
              this.diagramEditor.zoomToFit();
            }
            this.propertiesPanel?.reattachPanel();
            this.cdr.markForCheck();
          },
          error: error => {
            this.logger.error('Failed to load default diagram', error);
            this.isLoading = false;
            this.onEditorError(error);
          }
        });
    } catch (error) {
      if (this.destroyRef.destroyed) return;
      this.isLoading = false;
      this.onEditorError(error);
    }
  }

  /**
   * Subscribes to BPMN modeler events via the BpmnService reactive API.
   * `takeUntilDestroyed(destroyRef)` ties teardown to the component lifecycle.
   */
  private setupBpmnEventListeners(): void {
    this.bpmnService.selectionChanged$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(event => {
        if (event.newSelection.length > 0) {
          const element = event.newSelection[0];
          this.diagramStateService.setSelectedElement(element);
          this.customPropertiesService.setSelectedElement(element.id, element);
          this.updateValidationStatus();
        } else {
          this.diagramStateService.setSelectedElement(null);
          this.customPropertiesService.setSelectedElement(null);
          if (this.diagramStatus) {
            this.diagramStatus.setValidation({ isValid: true, errors: [] });
          }
        }
      });

    this.bpmnService.elementChanged$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ element }) => {
        this.diagramStateService.setDiagramModified();
        const selected = this.diagramStateService.getSelectedElement();
        if (this.customPropertiesService.getElementProperties(element.id) || selected?.id === element.id) {
          // Native-panel edits and undo/redo must replace cached UI values.
          this.customPropertiesService.initializeElementProperties(element.id, element, true);
          if (selected?.id === element.id) {
            this.customPropertiesService.setSelectedElement(element.id);
          }
        }
        this.updateValidationStatus();
      });

    this.bpmnService.importDone$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ error, warnings }) => {
        if (!error) {
          this.logger.info('Diagram imported successfully', warnings);
          if (this.diagramStatus) {
            this.diagramStatus.setStatus({
              message: 'Diagram imported successfully',
              type: 'success'
            });
          }
        } else {
          this.logger.error('Failed to import diagram', error);
          if (this.diagramStatus) {
            this.diagramStatus.setStatus({
              message: 'Failed to import diagram',
              type: 'error',
              details: error
            });
          }
        }
      });

    this.bpmnService.viewboxChanged$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ viewbox }) => {
        this.currentZoom = Math.round(viewbox.scale * 100);
        this.diagramStatus?.setZoomLevel(viewbox.scale);
        this.cdr.markForCheck();
      });
  }

  /**
   * Sets up component subscriptions
   */
  private setupSubscriptions(): void {
    this.diagramStateService.state$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(state => {
        this.updateStatusFromState(state);
        // BPMN events are deliberately outside NgZone. Ordinary fields and
        // Observable subscriptions do not notify Angular's rendering scheduler.
        this.cdr.markForCheck();
      });

    this.customPropertiesService.properties$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.updateValidationStatus());
  }

  /**
   * Updates status component based on diagram state
   */
  private updateStatusFromState(state: any): void {
    if (!this.diagramStatus) return;

    // Update zoom level if available
    if (this.diagramEditor?.isReady()) {
      const zoom = this.diagramEditor.getZoom();
      this.currentZoom = Math.round(zoom * 100);
      this.diagramStatus.setZoomLevel(zoom);
    }
  }

  /**
   * Updates validation status
   */
  private updateValidationStatus(): void {
    if (!this.diagramStatus) return;

    const selectedElement = this.diagramStateService.getSelectedElement();
    if (selectedElement) {
      const elementProps = this.customPropertiesService.getElementProperties(selectedElement.id);
      const validationInfo: ValidationInfo = {
        isValid: elementProps?.validationResult?.isValid ?? true,
        errors: elementProps?.validationResult?.errors?.map(e => e.message) ?? [],
        warnings: [] // Could be extended
      };
      this.diagramStatus.setValidation(validationInfo);
    }
  }

  // ===================
  // Editor Event Handlers
  // ===================

  /**
   * Handles editor ready event
   */
  onEditorReady(): void {
    this.isReady = true;
    this.isLoading = false;

    if (this.diagramStatus) {
      this.diagramStatus.setStatus({
        message: 'Editor ready',
        type: 'success'
      });
    }
  }

  /**
   * Handles editor errors
   */
  onEditorError(error: any): void {
    this.logger.error('Editor error:', error);

    if (this.diagramStatus) {
      this.diagramStatus.setStatus({
        message: 'Editor error occurred',
        type: 'error',
        details: error
      });
    }
    this.cdr.markForCheck();
  }

  // Individual event handlers removed - using direct service communication

  // ===================
  // Properties Panel Event Handlers
  // ===================

  /**
   * Handles property changes from properties panel
   */
  onPropertyChange(event: PropertyChangeEvent): void {
    this.diagramStateService.setDiagramModified();
    this.updateValidationStatus();

    if (this.diagramStatus) {
      this.diagramStatus.setStatus({
        message: `Property "${event.propertyId}" updated`,
        type: 'info'
      });
    }
  }

  /**
   * Handles validation changes from properties panel
   */
  onValidationChange(validation: { isValid: boolean; errors: string[] }): void {
    if (this.diagramStatus) {
      const validationInfo: ValidationInfo = {
        isValid: validation.isValid,
        errors: validation.errors,
        warnings: []
      };
      this.diagramStatus.setValidation(validationInfo);
    }
  }

  // ===================
  // Toolbar Event Handlers
  // ===================

  /**
   * Handles toolbar action clicks
   */
  onToolbarAction(actionId: string): void {
    if (this.diagramStatus) {
      this.diagramStatus.setStatus({
        message: `Action "${actionId}" executed`,
        type: 'info'
      });
    }
  }

  /**
   * Handles import request from toolbar
   */
  onImportRequested(): void {
    this.fileService.importFile(['.xml', '.bpmn'])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (fileResult) => {
          const validation = this.fileService.validateFileContent(fileResult.content, 'xml');
          if (!validation.isValid) {
            if (this.diagramStatus) {
              this.diagramStatus.setStatus({
                message: 'Invalid XML file',
                type: 'error',
                details: validation.error
              });
            }
            return;
          }

          const diagramName = fileResult.filename.replace(/\.(xml|bpmn)$/i, '');
          this.loadDiagram(fileResult.content, diagramName);
        },
        error: (error) => {
          this.logger.error('Failed to read file', error);
          if (this.diagramStatus) {
            this.diagramStatus.setStatus({
              message: 'Failed to read file',
              type: 'error',
              details: error
            });
          }
        }
      });
  }

  /**
   * Handles XML export request from toolbar
   */
  async onExportXmlRequested(): Promise<void> {
    try {
      const xml = await this.diagramEditor.exportXML({ format: true });
      const diagramName = this.diagramStateService.getDiagramName();

      this.fileService.exportFile({
        filename: diagramName || 'diagram',
        format: 'xml',
        content: xml
      });

      this.diagramStateService.setDiagramExported();
    } catch (error) {
      this.logger.error('Failed to export XML', error);
      if (this.diagramStatus) {
        this.diagramStatus.setStatus({
          message: 'Failed to export XML',
          type: 'error',
          details: error
        });
      }
    }
  }

  /**
   * Handles SVG export request from toolbar
   */
  async onExportSvgRequested(): Promise<void> {
    try {
      const svg = await this.diagramEditor.exportSVG();
      const diagramName = this.diagramStateService.getDiagramName();

      this.fileService.exportFile({
        filename: diagramName || 'diagram',
        format: 'svg',
        content: svg
      });
    } catch (error) {
      this.logger.error('Failed to export SVG', error);
      if (this.diagramStatus) {
        this.diagramStatus.setStatus({
          message: 'Failed to export SVG',
          type: 'error',
          details: error
        });
      }
    }
  }

  /**
   * Handles reset request from toolbar
   */
  onResetRequested(): void {
    const defaultXML = this.bpmnService.getDefaultXML();
    this.loadDiagram(defaultXML, 'Default Diagram', true);
  }

  private loadDiagram(xml: string, name: string, reset = false): void {
    defer(() => this.bpmnService.importXML(xml))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          // Do not discard unsaved state or cached properties on a failed import.
          if (reset) this.diagramStateService.resetDiagram();
          this.customPropertiesService.clearAllProperties();
          this.diagramStateService.setSelectedElement(null);
          this.diagramStateService.setDiagramLoaded(xml, name);
        },
        error: error => this.onEditorError(error)
      });
  }

  /**
   * Handles backup request from toolbar
   */
  async onBackupRequested(): Promise<void> {
    try {
      const xml = await this.diagramEditor.exportXML({ format: true });
      const selectedElement = this.diagramStateService.getSelectedElement();
      const elementProps = selectedElement ?
        this.customPropertiesService.exportElementProperties(selectedElement.id) : null;

      const backupData = {
        xml,
        properties: elementProps,
        state: this.diagramStateService.getCurrentState()
      };

      this.fileService.createBackup(backupData);
    } catch (error) {
      this.logger.error('Failed to create backup', error);
      if (this.diagramStatus) {
        this.diagramStatus.setStatus({
          message: 'Failed to create backup',
          type: 'error',
          details: error
        });
      }
    }
  }

  // ===================
  // View Control Handlers
  // ===================

  onZoomToFitRequested(): void {
    this.diagramEditor.zoomToFit();
    if (this.diagramStatus) {
      this.diagramStatus.setZoomLevel(this.diagramEditor.getZoom());
    }
  }

  onZoomInRequested(): void {
    const currentZoom = this.diagramEditor.getZoom();
    const newZoom = Math.min(currentZoom + 0.1, 3); // Max 300%
    this.diagramEditor.setZoom(newZoom);
    if (this.diagramStatus) {
      this.diagramStatus.setZoomLevel(newZoom);
    }
  }

  onZoomOutRequested(): void {
    const currentZoom = this.diagramEditor.getZoom();
    const newZoom = Math.max(currentZoom - 0.1, 0.1); // Min 10%
    this.diagramEditor.setZoom(newZoom);
    if (this.diagramStatus) {
      this.diagramStatus.setZoomLevel(newZoom);
    }
  }

  onUndoRequested(): void {
    if (!this.isReady) return;
    this.bpmnService.getCommandStack()?.undo();
  }

  onRedoRequested(): void {
    if (!this.isReady) return;
    this.bpmnService.getCommandStack()?.redo();
  }

  /**
   * Toggles the properties drawer (side panel on desktop, bottom sheet on mobile)
   */
  togglePropertiesPanel(): void {
    this.propertiesOpen = !this.propertiesOpen;
  }

  // ===================
  // Public API for Component Access
  // ===================

  /**
   * Gets the current diagram name
   */
  getDiagramName(): string {
    return this.diagramStateService.getDiagramName();
  }

  /**
   * Checks if there are unsaved changes
   */
  hasUnsavedChanges(): boolean {
    return this.diagramStateService.hasUnsavedChanges();
  }

  /**
   * Checks if the diagram is in readonly mode
   */
  isReadonly(): boolean {
    return false; // Could be made configurable
  }

  /**
   * Gets custom toolbar actions
   */
  getCustomToolbarActions(): ToolbarAction[] {
    return [
      // Custom actions can be added here
    ];
  }
}
