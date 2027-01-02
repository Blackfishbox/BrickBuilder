import type { Dispatch, ReactNode, SetStateAction } from "react";
import { CONTROL_SYMBOLS, SelectionOperationIcon, SelectionRegionIcon } from "./control-symbols";
import { CanvasDisplayMenu } from "./canvas-display-menu";
import type { EdgeMode } from "./edge-mode";
import type { SelectionOperation } from "./selection-state";
import type { ToolMode } from "../editor/model";
import type { MessageId } from "@/i18n/messages";
import type { useI18n } from "@/i18n/I18nProvider";

type Translate = ReturnType<typeof useI18n>["t"];
type SelectionGestureMode = "off" | "rectangle" | "lasso";

interface ConnectionStatus {
  id: MessageId;
  values?: Record<string, string | number>;
}

const SINGLE_CONNECTION: Partial<Record<MessageId, MessageId>> = {
  "canvas.connectionCount": "canvas.connectionCount.one",
  "canvas.magnetSnapped": "canvas.magnetSnapped.one",
};
const connectionMessage = ({ id, values }: ConnectionStatus) => values?.count === 1 ? SINGLE_CONNECTION[id] ?? id : id;

interface CanvasInteractionControlsProps {
  showConstructionControls: boolean;
  submodelActions?: ReactNode;
  toolMode: ToolMode;
  darkMode: boolean;
  edgeMode: EdgeMode;
  onEdgeModeChange?: (mode: EdgeMode) => void;
  showConnections: boolean;
  setShowConnections(value: boolean): void;
  showCollisions: boolean;
  setShowCollisions(value: boolean): void;
  showFloating: boolean;
  setShowFloating(value: boolean): void;
  showRotationHandles: boolean;
  setShowRotationHandles?: (value: boolean) => void;
  autoSelectAfterPlacement: boolean;
  setAutoSelectAfterPlacement: Dispatch<SetStateAction<boolean>>;
  selectionGestureMode: SelectionGestureMode;
  selectionRegionLabel: string;
  cycleSelectionGestureMode(): void;
  selectionOperation: SelectionOperation;
  selectionOperationLabel: string;
  cycleSelectionOperation(): void;
  groupSelectionOpen: boolean;
  onToggleGroupSelection?: () => void;
  multiSelectOnTap: boolean;
  viewPartSelectionEnabled: boolean;
  setMultiSelectOnTap: Dispatch<SetStateAction<boolean>>;
  connectionStatus: ConnectionStatus | null;
  autoSelectOnTap: boolean;
  setAutoSelectOnTap: Dispatch<SetStateAction<boolean>>;
  setToggleToast(value: string): void;
  onTurnPlacement?: () => void;
  t: Translate;
}

export function CanvasInteractionControls({
  showConstructionControls,
  submodelActions,
  toolMode,
  darkMode,
  edgeMode,
  onEdgeModeChange,
  showConnections,
  setShowConnections,
  showCollisions,
  setShowCollisions,
  showFloating,
  setShowFloating,
  showRotationHandles,
  setShowRotationHandles,
  autoSelectAfterPlacement,
  setAutoSelectAfterPlacement,
  selectionGestureMode,
  selectionRegionLabel,
  cycleSelectionGestureMode,
  selectionOperation,
  selectionOperationLabel,
  cycleSelectionOperation,
  groupSelectionOpen,
  onToggleGroupSelection,
  multiSelectOnTap,
  viewPartSelectionEnabled,
  setMultiSelectOnTap,
  connectionStatus,
  autoSelectOnTap,
  setAutoSelectOnTap,
  setToggleToast,
  onTurnPlacement,
  t,
}: CanvasInteractionControlsProps) {
  const editing = toolMode === "build" || toolMode === "select";
  const displayMenu = showConstructionControls && <CanvasDisplayMenu t={t} setToggleToast={setToggleToast}
    edgeMode={edgeMode} onEdgeModeChange={onEdgeModeChange} options={[
      // Connections are marked at the part being built or selected.
      ...(editing ? [{ icon: CONTROL_SYMBOLS.connections, label: "canvas.display.connections", ariaLabel: "canvas.showConnections",
        on: "canvas.connectionsOn", off: "canvas.connectionsOff", active: showConnections, onChange: setShowConnections } as const] : []),
      { icon: CONTROL_SYMBOLS.collisions, label: "canvas.display.collisions", ariaLabel: "canvas.showCollisionWarning",
        on: "canvas.collisionOn", off: "canvas.collisionOff", active: showCollisions, onChange: setShowCollisions },
      { icon: CONTROL_SYMBOLS.floatingParts, label: "canvas.display.floating", ariaLabel: "canvas.showFloatingWarning",
        on: "canvas.floatingOn", off: "canvas.floatingOff", active: showFloating, onChange: setShowFloating },
      // The handles belong to selected parts.
      ...(toolMode === "select" && setShowRotationHandles ? [{
        icon: CONTROL_SYMBOLS.rotationHandles, label: "canvas.display.rotationHandles", ariaLabel: "canvas.showRotationHandles",
        on: "canvas.rotationHandlesOn", off: "canvas.rotationHandlesOff", active: showRotationHandles, onChange: setShowRotationHandles,
      } as const] : []),
    ]} />;
  return <>
    {/* The space on the right belongs to the button that fits the model. */}
    {(showConstructionControls || submodelActions || toolMode === "select") && toolMode !== "view" && <div data-testid="construction-controls" className="absolute bottom-2 left-2 right-[62px] z-10 flex flex-wrap items-center gap-2 pointer-events-none">
      {showConstructionControls && <>
        {displayMenu}
        {toolMode === "build" && onTurnPlacement && <button type="button" data-testid="button-turn-placement"
          className="canvas-control-toggle pointer-events-auto rounded-xl border border-border bg-card/95 text-foreground shadow-sm"
          aria-label={t("canvas.turnPlacement")} title={t("canvas.turnPlacement")}
          onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
          onClick={onTurnPlacement}>
          <CONTROL_SYMBOLS.turnRight size={18} aria-hidden="true" />
          <span>{t("canvas.short.turn")}</span>
        </button>}
        {toolMode === "build" && <button type="button" data-testid="button-auto-select-after-placement"
          className={`canvas-control-toggle view-tap-select-toggle pointer-events-auto rounded-xl border shadow-sm ${autoSelectAfterPlacement
            ? "border-primary bg-card/95 text-primary"
            : "border-border bg-card/95 text-foreground"}`}
          aria-label={t(autoSelectAfterPlacement ? "canvas.autoSelectAfterPlacementOn" : "canvas.autoSelectAfterPlacementOff")}
          aria-pressed={autoSelectAfterPlacement}
          title={t(autoSelectAfterPlacement ? "canvas.autoSelectAfterPlacementOn" : "canvas.autoSelectAfterPlacementOff")}
          onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
          onClick={() => {
            setAutoSelectAfterPlacement(!autoSelectAfterPlacement);
            setToggleToast(t(autoSelectAfterPlacement ? "canvas.autoSelectAfterPlacementOff" : "canvas.autoSelectAfterPlacementOn"));
          }}>
          <CONTROL_SYMBOLS.buildSwitch size={18} aria-hidden="true" />
          <span>{t("canvas.short.autoSelect")}</span>
        </button>}
        {toolMode === "select" && <>
          <button type="button" data-testid="button-selection-region-mode"
            className={`canvas-control-toggle selection-region-toggle pointer-events-auto rounded-xl border shadow-sm ${
              selectionGestureMode !== "off"
                ? "border-primary bg-card/95 text-primary"
                : "border-border bg-card/95 text-foreground"
            }`}
            aria-label={t("selection.region.toggle", { mode: selectionRegionLabel })}
            aria-pressed={selectionGestureMode !== "off"}
            title={t("selection.region.toggle", { mode: selectionRegionLabel })}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            onClick={cycleSelectionGestureMode}>
            <SelectionRegionIcon mode={selectionGestureMode} />
            <span>{t(`canvas.short.region.${selectionGestureMode}`)}</span>
          </button>
          {selectionGestureMode !== "off" && <button type="button" data-testid="button-selection-operation"
            className={`canvas-control-toggle selection-operation-toggle pointer-events-auto rounded-xl border shadow-sm ${
              "border-border bg-card/95 text-foreground"
            }`}
            aria-label={t("selection.operation.current", { mode: selectionOperationLabel })}
            title={t("selection.operation.current", { mode: selectionOperationLabel })}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            onClick={cycleSelectionOperation}>
            <SelectionOperationIcon operation={selectionOperation} />
            <span>{t(`canvas.short.operation.${selectionOperation}`)}</span>
          </button>}
        </>}
      </>}
      {toolMode === "select" && <button type="button" data-testid="button-group-selection"
        className={`canvas-control-toggle pointer-events-auto rounded-xl border shadow-sm ${
          groupSelectionOpen
            ? "border-primary bg-card/95 text-primary"
            : "border-border bg-card/95 text-foreground"
        }`}
        aria-label={t("group.open")} aria-expanded={groupSelectionOpen}
        aria-controls="rotation-selection-panel-mobile"
        title={t("group.title")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => onToggleGroupSelection?.()}>
        <CONTROL_SYMBOLS.group size={18} aria-hidden="true" />
        <span>{t("canvas.short.list")}</span>
      </button>}
      {showConstructionControls && toolMode === "select" && <button type="button" data-testid="button-multiselect-on-tap"
        className={`canvas-control-toggle multi-select-toggle pointer-events-auto rounded-xl border shadow-sm ${
          multiSelectOnTap
            ? "border-primary bg-card/95 text-primary"
            : "border-border bg-card/95 text-foreground"
        }`}
        aria-label={t(multiSelectOnTap ? "canvas.multiSelectOnTapOn" : "canvas.multiSelectOnTapOff")}
        aria-pressed={multiSelectOnTap}
        title={t(multiSelectOnTap ? "canvas.multiSelectOnTapOn" : "canvas.multiSelectOnTapOff")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => {
          setMultiSelectOnTap(!multiSelectOnTap);
          setToggleToast(t(multiSelectOnTap ? "canvas.multiSelectOnTapOff" : "canvas.multiSelectOnTapOn"));
        }}>
        <CONTROL_SYMBOLS.directMultiSelect size={18} aria-hidden="true" />
        <span>{t("canvas.short.several")}</span>
      </button>}
      {showConstructionControls && showConnections && connectionStatus &&
        <span role="status" data-testid="connection-status" className="canvas-connection-status">
          {t(connectionMessage(connectionStatus), connectionStatus.values)}
        </span>}
      {submodelActions && <div className="canvas-submodel-actions pointer-events-auto" data-canvas-overlay>{submodelActions}</div>}
    </div>}
    {toolMode === "view" && viewPartSelectionEnabled && <div className="absolute bottom-2 left-2 right-[62px] z-10 flex flex-wrap items-center gap-2 pointer-events-none">
      {displayMenu}
      <button type="button" data-testid="button-view-tap-select-toggle"
        className={`canvas-control-toggle view-tap-select-toggle pointer-events-auto rounded-xl border shadow-sm ${autoSelectOnTap
          ? "border-primary bg-card/95 text-primary"
          : "border-border bg-card/95 text-foreground"}`}
        aria-label={t(autoSelectOnTap ? "canvas.autoSelectOn" : "canvas.autoSelectOff")}
        aria-pressed={autoSelectOnTap}
        title={t(autoSelectOnTap ? "canvas.autoSelectOnTitle" : "canvas.autoSelectOffTitle")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => {
          setAutoSelectOnTap(!autoSelectOnTap);
          setToggleToast(t(autoSelectOnTap ? "canvas.tapToggleOff" : "canvas.tapToggleOn"));
        }}>
        <CONTROL_SYMBOLS.tapSelect size={18} aria-hidden="true" />
        <span>{t("canvas.short.tapSelect")}</span>
      </button>
      {submodelActions && <div className="canvas-submodel-actions pointer-events-auto" data-canvas-overlay>{submodelActions}</div>}
    </div>}
  </>;
}
