import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Star } from "lucide-react";
import "./tilt-controls.css";
import "./joint-controls.css";
import { useI18n } from "@/i18n/I18nProvider";
import { CONTROL_SYMBOLS } from "@/features/engine/control-symbols";
import { DialogCloseButton } from "@/components/ui/dialog";
import { jointViews, type JointView } from "@/features/connections/joints";
import { splitAssembly } from "@/features/connections/joint-assembly";
import { detectJointLimits } from "@/features/engine/joint-limits";
import type { BuilderDocument } from "./model";
import { clampAngle, jointScopeIds, setJointAngle, type JointScope } from "./joint-edit";
import DraggablePanel from "./DraggablePanel";

export interface JointAxisMarker {
  point: [number, number, number];
  axis: [number, number, number];
}

interface JointOptions {
  document: BuilderDocument;
  selectedId: string | null;
  /** Look for joints at the selection; the button only appears if there are any. */
  enabled: boolean;
  open: boolean;
  /** Start and finish one undo step. */
  onBegin(): void;
  onApply(edit: (start: BuilderDocument) => BuilderDocument): void;
  onEnd(): void;
}

/** State of the joint panel; shared by its mobile and desktop buttons. */
export function useJoints({ document, selectedId, enabled, open, onBegin, onApply, onEnd }: JointOptions) {
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  const [scope, setScope] = useState<JointScope>("side");
  const [draft, setDraft] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const gesture = useRef<{ view: JointView; ids: string[] } | null>(null);
  const cache = useRef<JointView[]>([]);
  const [limits, setLimits] = useState<{ key: string; min: number; max: number } | null>(null);
  const [progress, setProgress] = useState(0);
  /** The last document change was a turn of the shown joint. */
  const turned = useRef(false);

  const views = useMemo(() => {
    // Keep the joint fixed while dragging; its own rotation must not move the axis.
    if (gesture.current) return cache.current;
    cache.current = enabled && selectedId ? jointViews(document, selectedId) : [];
    return cache.current;
  }, [enabled, selectedId, document.id, document.imported, document.bricks, document.joints, revision]);

  const view = views.find(entry => entry.key === chosenKey) ?? views[0] ?? null;
  const partAvailable = !!view && view.side.length > 1 &&
    (selectedId === view.setting.first || selectedId === view.setting.second);
  const activeScope: JointScope = scope === "part" && !partAvailable ? "side" : scope;
  const ids = view && selectedId ? jointScopeIds(view, activeScope, selectedId) : [];

  // The joint stops where parts would collide. Turning it does not move that
  // stop, so only other changes to the model need a new search.
  const limitKey = open && view && selectedId
    ? [document.id, selectedId, view.key, activeScope].join("|") : "";
  const range = limits?.key === limitKey ? limits : null;
  useEffect(() => {
    const own = turned.current;
    turned.current = false;
    if (!limitKey || !view || own && range) return;
    const controller = new AbortController();
    const source = view.split ? splitAssembly(document, view.split)?.document ?? document : document;
    const done = (min: number, max: number) => {
      if (!controller.signal.aborted) setLimits({ key: limitKey, min, max });
    };
    setLimits(null);
    setProgress(0);
    // Let the waiting notice appear before the first heavy check.
    const timer = setTimeout(() => {
      detectJointLimits(source, view, ids, controller.signal, fraction => {
        if (!controller.signal.aborted) setProgress(Math.round(fraction * 100));
      }).then(found => done(found.min, found.max), () => done(-180, 180));
    }, 30);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [limitKey, document.imported, document.bricks]);
  useEffect(() => { setScope("side"); setChosenKey(null); }, [selectedId]);

  const finish = () => {
    if (!gesture.current) return;
    gesture.current = null;
    onEnd();
    setDraft(null);
    setRevision(value => value + 1);
  };
  useEffect(() => { if (!open) finish(); }, [open]);

  const begin = () => {
    if (gesture.current || !view || !range) return;
    onBegin();
    gesture.current = { view, ids };
  };
  const turn = (angle: number) => {
    const current = gesture.current;
    if (!current || !range || !Number.isFinite(angle)) return;
    const next = clampAngle(angle, range.min, range.max);
    turned.current = true;
    setDraft(next);
    onApply(start => setJointAngle(start, current.view, current.ids, next));
  };

  const point = view?.point.toArray(), axis = view?.axis.toArray();
  const markerKey = point && axis ? [...point, ...axis].join(",") : "";
  const marker = useMemo<JointAxisMarker | null>(() => point && axis ? { point, axis } : null, [markerKey]);

  return {
    views, view, marker, ids, partAvailable, range, progress,
    scope: activeScope,
    angle: draft ?? view?.angle ?? 0,
    choose: (key: string) => { finish(); setChosenKey(key); },
    setScope: (next: JointScope) => { finish(); setScope(next); },
    begin, turn, finish,
    set: (angle: number) => { begin(); turn(angle); finish(); },
  };
}

export type Joints = ReturnType<typeof useJoints>;

export default function JointControls({
  joints, open, onOpenChange, locked, onLocked, darkMode = false, portalOnMobile = false,
}: {
  joints: Joints;
  open: boolean;
  onOpenChange(open: boolean): void;
  locked: boolean;
  onLocked(): void;
  darkMode?: boolean;
  portalOnMobile?: boolean;
}) {
  const { t } = useI18n();
  const id = useId().replace(/:/g, "");
  const { view, range } = joints;
  if (!view) return null;

  if (locked) return <div className="tilt-controls joint-controls">
    <button type="button" className="tilt-controls-toggle joint-controls-toggle" data-premium-locked="true"
      aria-label={t("joint.premiumRequired")} title={t("joint.premiumRequired")}
      data-testid="button-joint-controls" onClick={onLocked}>
      <CONTROL_SYMBOLS.joint size={17} aria-hidden="true" />
      <Star className="submodel-toggle-badge" size={12} aria-hidden="true" />
    </button>
  </div>;

  const degrees = Math.round(joints.angle * 10) / 10;
  // Parts in the way on both sides: there is nothing to adjust.
  const blocked = !!range && range.max - range.min < 1;
  return <div className="tilt-controls joint-controls" data-open={open}>
    <button type="button" className={`tilt-controls-toggle joint-controls-toggle${open ? " is-open" : ""}`}
      aria-label={t("joint.open")} title={t("joint.title")} aria-expanded={open} aria-controls={`joint-panel-${id}`}
      data-testid="button-joint-controls" onClick={() => onOpenChange(!open)}>
      <CONTROL_SYMBOLS.joint size={17} aria-hidden="true" />
    </button>
    <DraggablePanel className={`tilt-panel joint-panel${darkMode ? " is-dark" : ""}`} panelId={`joint-panel-${id}`}
      title={t("joint.title")} headingClassName="tilt-panel-heading" handleTestId="button-move-joint-panel"
      testId="joint-panel" portalOnMobile={portalOnMobile} hidden={!open}
      headingActions={<DialogCloseButton className="joint-close" data-testid="button-close-joints"
        label={t("common.close")} onClick={() => onOpenChange(false)} />}>
      {open && <>
        {joints.views.length > 1 && <label className="tilt-anchor-control">
            <span>{t("joint.pivot")}</span>
            <select aria-label={t("joint.pivot")} value={view.key} data-testid="select-joint"
              onChange={event => joints.choose(event.currentTarget.value)}>
              {joints.views.map((entry, index) => <option key={entry.key} value={entry.key}>
                {index + 1} · {t(`joint.kind.${entry.kind}`)} ({entry.point.toArray().map(value => Math.round(value * 10) / 10).join(", ")})
              </option>)}
            </select>
          </label>}
        <label className="tilt-anchor-control">
          <span>{t("joint.scope")}</span>
          <select aria-label={t("joint.scope")} value={joints.scope} data-testid="select-joint-scope"
            onChange={event => joints.setScope(event.currentTarget.value as JointScope)}>
            <option value="side">{t("joint.scope.side", { count: view.side.length })}</option>
            <option value="other">{t("joint.scope.other", { count: view.other.length })}</option>
            {joints.partAvailable && <option value="part">{t("joint.scope.part")}</option>}
          </select>
        </label>
        {!range && <div className="joint-checking" role="status" data-testid="joint-checking">
          <strong>{t("joint.checking", { percent: joints.progress })}</strong>
          <progress max={100} value={joints.progress} aria-label={t("joint.checking", { percent: joints.progress })} />
          <span>{t("joint.checking.wait")}</span>
        </div>}
        {blocked ? <div className="joint-checking" role="status" data-testid="joint-blocked">
          <strong>{t("joint.blocked")}</strong>
        </div> : <div className="tilt-axis-control" aria-busy={!range}>
          <label htmlFor={`${id}-angle`}>{t("joint.angle")}</label>
          <input id={`${id}-angle`} type="range" step="1" disabled={!range}
            min={range?.min ?? -180} max={range?.max ?? 180}
            value={degrees} data-testid="slider-joint-angle" aria-valuetext={t("tilt.degrees", { degrees })}
            onPointerDown={joints.begin} onPointerUp={joints.finish} onPointerCancel={joints.finish}
            onKeyUp={joints.finish} onBlur={joints.finish}
            onChange={event => { joints.begin(); joints.turn(Number(event.currentTarget.value)); }} />
          <output htmlFor={`${id}-angle`} data-testid="value-joint-angle">{degrees}°</output>
          <div className="tilt-rotation-detents joint-steps">
            {[-15, -1, 1, 15]
              // A step wider than the joint can swing from 0° is pointless.
              .filter(step => !range || Math.abs(step) <= Math.max(-range.min, range.max))
              .map(step => <button key={step} type="button" data-testid={`button-joint-step-${step}`}
              aria-label={t("joint.step", { degrees: step })}
              disabled={!range || (step > 0 ? joints.angle >= range.max : joints.angle <= range.min)}
              onClick={() => joints.set(joints.angle + step)}>{step > 0 ? `+${step}` : step}°</button>)}
            <button type="button" data-testid="button-joint-zero" disabled={!range} onClick={() => joints.set(0)}>0°</button>
          </div>
        </div>}
      </>}
    </DraggablePanel>
  </div>;
}
