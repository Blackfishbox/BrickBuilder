import type { useI18n } from "@/i18n/I18nProvider";
import type { CollisionPair, CollisionProgress } from "./collision-warning";
import DraggablePanel from "../editor/DraggablePanel";

type Translate = ReturnType<typeof useI18n>["t"];

interface CollisionState {
  count: number;
  pairs: CollisionPair[];
  uncertain: boolean;
  uncertainIds: string[];
  pending: boolean;
  failed: boolean;
  progress: CollisionProgress | null;
}

interface ConfirmedPair {
  key: string;
  a: string;
  b: string;
  firstLabel: string;
  secondLabel: string;
}

interface UncertainPart {
  id: string;
  number: number;
  label: string;
}

interface CanvasCollisionPanelProps {
  state: CollisionState;
  confirmedPairs: ConfirmedPair[];
  activePairIndex: number;
  activePairKey: string | null;
  selectedId: string | null;
  selectedIds?: readonly string[];
  uncertainParts: UncertainPart[];
  t: Translate;
  onStepPair(delta: -1 | 1): void;
  onInspectPair(pair: ConfirmedPair): void;
  onSelectUncertain(id: string): void;
}

export function CanvasCollisionPanel({
  state,
  confirmedPairs,
  activePairIndex,
  activePairKey,
  selectedId,
  selectedIds,
  uncertainParts,
  t,
  onStepPair,
  onInspectPair,
  onSelectUncertain,
}: CanvasCollisionPanelProps) {
  return <DraggablePanel
    className="canvas-collision-status" testId="collision-warning" title={t("canvas.collisionTitle")}
    headingClassName="canvas-collision-heading" handleTestId="button-move-collision-panel">
    <div role="status">{state.pending ? <>
      {state.progress?.phase === "snapshot" ? t("canvas.collisionPreparingModel")
        : state.progress?.phase === "preparing" ? t("canvas.collisionPreparing") : t("canvas.collisionChecking")}
      {state.progress && <> · {Math.floor(state.progress.percent)} %</>}
      {state.progress && <progress className="ml-2 h-2 w-20 align-middle" aria-label={t("canvas.collisionProgress")}
        max={100} value={state.progress.percent} />}
      {!state.progress && " …"}
    </> : state.count
      ? <>{t("canvas.colliding", { count: state.count })}
        {state.uncertain && <> · {t("canvas.collisionPartial")}</>}</>
      : state.failed ? t("canvas.collisionFailed")
      : state.uncertain ? t("canvas.collisionUncertain")
      : t("canvas.noCollision")}</div>
    {!state.pending && confirmedPairs.length > 0 && <div className="canvas-collision-pairs" data-testid="collision-pairs">
      <div className="canvas-collision-pairs-header">
        <span>{t(confirmedPairs.length === 1 ? "canvas.collisionPairOne" : "canvas.collisionPairMany", { count: confirmedPairs.length })}</span>
        {confirmedPairs.length > 1 && <div className="canvas-collision-pair-nav">
          {activePairIndex >= 0 && <span className="canvas-collision-pair-counter" data-testid="collision-pair-position">
            {activePairIndex + 1} / {confirmedPairs.length}
          </span>}
          <button type="button" data-testid="button-collision-pair-prev" aria-label={t("canvas.previousCollisionPair")}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            onClick={() => onStepPair(-1)}>
            ‹
          </button>
          <button type="button" data-testid="button-collision-pair-next" aria-label={t("canvas.nextCollisionPair")}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            onClick={() => onStepPair(1)}>
            ›
          </button>
        </div>}
      </div>
      <div className="canvas-collision-pairs-list" role="group" aria-label={t("canvas.collisionPairsList")}>
        {confirmedPairs.map(pair => {
          const isActive = pair.key === activePairKey;
          return <button key={pair.key} type="button" data-testid="collision-pair"
            data-collision-pair-a={pair.a} data-collision-pair-b={pair.b}
            aria-pressed={isActive}
            aria-label={t("canvas.inspectCollisionPair", { first: pair.firstLabel, second: pair.secondLabel })}
            title={`${pair.firstLabel} ↔ ${pair.secondLabel}`}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            onClick={() => onInspectPair(pair)}>
            {pair.firstLabel} ↔ {pair.secondLabel}
          </button>;
        })}
      </div>
    </div>}
    {!state.pending && uncertainParts.length > 0 && <div className="canvas-collision-uncertain-parts" data-testid="collision-uncertain-parts">
      <span>{t("canvas.collisionUncertainParts", { count: uncertainParts.length })}</span>
      <div className="canvas-collision-uncertain-list">
        {uncertainParts.map(part => <button key={part.id} type="button" data-testid="uncertain-collision-part"
          data-uncertain-part-id={part.id} aria-label={t("canvas.selectUncertainPart", { part: `${part.label} · ${part.number}` })}
          aria-pressed={selectedId === part.id || Boolean(selectedIds?.includes(part.id))}
          title={`${part.label} · ${part.number}`}
          onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
          onClick={() => onSelectUncertain(part.id)}>
          {part.label}
        </button>)}
      </div>
    </div>}
  </DraggablePanel>;
}
