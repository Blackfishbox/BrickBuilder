import type { Dispatch, ReactNode, SetStateAction } from "react";
import { CONTROL_SYMBOLS, SelectionOperationIcon, SelectionRegionIcon } from "./control-symbols";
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
  showConnections: boolean;
  setShowConnections(value: boolean): void;
  showCollisions: boolean;
  setShowCollisions(value: boolean): void;
  showFloating: boolean;
  setShowFloating(value: boolean): void;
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
  t: Translate;
}

export function CanvasInteractionControls({
  showConstructionControls,
  submodelActions,
  toolMode,
  darkMode,
  showConnections,
  setShowConnections,
  showCollisions,
  setShowCollisions,
  showFloating,
  setShowFloating,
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
  t,
}: CanvasInteractionControlsProps) {
  return <>
    {/* The space on the right belongs to the button that fits the model. */}
    {(showConstructionControls || submodelActions || toolMode === "select") && toolMode !== "view" && <div data-testid="construction-controls" className="absolute bottom-2 left-2 right-[62px] z-10 flex flex-wrap items-center gap-2 pointer-events-none">
      {showConstructionControls && <>
        {toolMode !== "delete" && <>
          <button type="button" className="canvas-control-toggle pointer-events-auto rounded-xl border bg-white/95 px-3 py-3 text-xs font-semibold shadow-sm"
            aria-pressed={showConnections} aria-label={t("canvas.showConnections")}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            title={t(showConnections ? "canvas.connectionsOn" : "canvas.connectionsOff")}
            onClick={() => { setShowConnections(!showConnections); setToggleToast(t(showConnections ? "canvas.connectionsOff" : "canvas.connectionsOn")); }}>
            <CONTROL_SYMBOLS.connections size={20} aria-hidden="true" />
          </button>
          <button type="button" className="canvas-control-toggle pointer-events-auto rounded-xl border bg-white/95 px-3 py-3 text-xs font-semibold shadow-sm"
            aria-pressed={showCollisions} aria-label={t("canvas.showCollisionWarning")}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            title={t(showCollisions ? "canvas.collisionOn" : "canvas.collisionOff")}
            onClick={() => { setShowCollisions(!showCollisions); setToggleToast(t(showCollisions ? "canvas.collisionOff" : "canvas.collisionOn")); }}>
            <CONTROL_SYMBOLS.collisions size={20} aria-hidden="true" />
          </button>
          <button type="button" className="canvas-control-toggle pointer-events-auto rounded-xl border bg-white/95 px-3 py-3 text-xs font-semibold shadow-sm"
            aria-pressed={showFloating} aria-label={t("canvas.showFloatingWarning")}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            title={t(showFloating ? "canvas.floatingOn" : "canvas.floatingOff")}
            onClick={() => { setShowFloating(!showFloating); setToggleToast(t(showFloating ? "canvas.floatingOff" : "canvas.floatingOn")); }}>
            <CONTROL_SYMBOLS.floatingParts size={20} aria-hidden="true" />
          </button>
        </>}
        {toolMode === "build" && <button type="button" data-testid="button-auto-select-after-placement"
          className={`canvas-control-toggle view-tap-select-toggle pointer-events-auto min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${autoSelectAfterPlacement
            ? darkMode ? "border-orange-400 bg-stone-800 text-orange-300" : "border-orange-600 bg-white/95 text-orange-700"
            : darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"}`}
          aria-label={t(autoSelectAfterPlacement ? "canvas.autoSelectAfterPlacementOn" : "canvas.autoSelectAfterPlacementOff")}
          aria-pressed={autoSelectAfterPlacement}
          title={t(autoSelectAfterPlacement ? "canvas.autoSelectAfterPlacementOn" : "canvas.autoSelectAfterPlacementOff")}
          onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
          onClick={() => {
            setAutoSelectAfterPlacement(!autoSelectAfterPlacement);
            setToggleToast(t(autoSelectAfterPlacement ? "canvas.autoSelectAfterPlacementOff" : "canvas.autoSelectAfterPlacementOn"));
          }}>
          <CONTROL_SYMBOLS.buildSwitch size={20} aria-hidden="true" />
        </button>}
        {toolMode === "select" && <>
          <button type="button" data-testid="button-selection-region-mode"
            className={`canvas-control-toggle selection-region-toggle pointer-events-auto min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${
              selectionGestureMode !== "off"
                ? darkMode ? "border-cyan-400 bg-stone-800 text-cyan-200" : "border-cyan-600 bg-white/95 text-cyan-800"
                : darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"
            }`}
            aria-label={t("selection.region.toggle", { mode: selectionRegionLabel })}
            aria-pressed={selectionGestureMode !== "off"}
            title={t("selection.region.toggle", { mode: selectionRegionLabel })}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            onClick={cycleSelectionGestureMode}>
            <SelectionRegionIcon mode={selectionGestureMode} />
          </button>
          {selectionGestureMode !== "off" && <button type="button" data-testid="button-selection-operation"
            className={`canvas-control-toggle selection-operation-toggle pointer-events-auto min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${
              darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"
            }`}
            aria-label={t("selection.operation.current", { mode: selectionOperationLabel })}
            title={t("selection.operation.current", { mode: selectionOperationLabel })}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            onClick={cycleSelectionOperation}>
            <SelectionOperationIcon operation={selectionOperation} />
          </button>}
        </>}
      </>}
      {toolMode === "select" && <button type="button" data-testid="button-group-selection"
        className={`canvas-control-toggle pointer-events-auto min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${
          groupSelectionOpen
            ? darkMode ? "border-orange-400 bg-stone-800 text-orange-300" : "border-orange-600 bg-white/95 text-orange-700"
            : darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"
        }`}
        aria-label={t("group.open")} aria-expanded={groupSelectionOpen}
        aria-controls="rotation-selection-panel-mobile"
        title={t("group.title")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => onToggleGroupSelection?.()}>
        <CONTROL_SYMBOLS.group size={20} aria-hidden="true" />
      </button>}
      {showConstructionControls && toolMode === "select" && <button type="button" data-testid="button-multiselect-on-tap"
        className={`canvas-control-toggle multi-select-toggle pointer-events-auto min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${
          multiSelectOnTap
            ? darkMode ? "border-cyan-400 bg-stone-800 text-cyan-200" : "border-cyan-600 bg-white/95 text-cyan-800"
            : darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"
        }`}
        aria-label={t(multiSelectOnTap ? "canvas.multiSelectOnTapOn" : "canvas.multiSelectOnTapOff")}
        aria-pressed={multiSelectOnTap}
        title={t(multiSelectOnTap ? "canvas.multiSelectOnTapOn" : "canvas.multiSelectOnTapOff")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => {
          setMultiSelectOnTap(!multiSelectOnTap);
          setToggleToast(t(multiSelectOnTap ? "canvas.multiSelectOnTapOff" : "canvas.multiSelectOnTapOn"));
        }}>
        <CONTROL_SYMBOLS.directMultiSelect size={20} aria-hidden="true" />
      </button>}
      {showConstructionControls && showConnections && connectionStatus &&
        <span role="status" data-testid="connection-status" className="rounded-lg bg-white/95 px-2 py-2 text-xs shadow-sm">
          {t(connectionMessage(connectionStatus), connectionStatus.values)}
        </span>}
      {submodelActions && <div className="canvas-submodel-actions pointer-events-auto" data-canvas-overlay>{submodelActions}</div>}
    </div>}
    {toolMode === "view" && viewPartSelectionEnabled && <div className="absolute bottom-2 left-2 z-10 flex items-center gap-2">
      <button type="button" data-testid="button-view-tap-select-toggle"
        className={`canvas-control-toggle view-tap-select-toggle min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${autoSelectOnTap
          ? darkMode ? "border-orange-400 bg-stone-800 text-orange-300" : "border-orange-600 bg-white/95 text-orange-700"
          : darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"}`}
        aria-label={t(autoSelectOnTap ? "canvas.autoSelectOn" : "canvas.autoSelectOff")}
        aria-pressed={autoSelectOnTap}
        title={t(autoSelectOnTap ? "canvas.autoSelectOnTitle" : "canvas.autoSelectOffTitle")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => {
          setAutoSelectOnTap(!autoSelectOnTap);
          setToggleToast(t(autoSelectOnTap ? "canvas.tapToggleOff" : "canvas.tapToggleOn"));
        }}>
        <CONTROL_SYMBOLS.tapSelect size={20} aria-hidden="true" />
      </button>
      {submodelActions && <div className="canvas-submodel-actions" data-canvas-overlay>{submodelActions}</div>}
    </div>}
  </>;
}
