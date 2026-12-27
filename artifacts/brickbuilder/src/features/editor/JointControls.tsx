import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Star } from "lucide-react";
import "./tilt-controls.css";
import "./joint-controls.css";
import { useI18n } from "@/i18n/I18nProvider";
import { CONTROL_SYMBOLS } from "@/features/engine/control-symbols";
import { DialogCloseButton } from "@/components/ui/dialog";
import { jointViews, type JointView } from "@/features/connections/joints";
import { detectJointLimits } from "@/features/engine/joint-limits";
import type { BuilderDocument } from "./model";
import { clampAngle, jointScopeIds, setJointAngle, setJointLimits, type JointScope } from "./joint-edit";
import DraggablePanel from "./DraggablePanel";

export interface JointAxisMarker {
  point: [number, number, number];
  axis: [number, number, number];
}

interface JointOptions {
  document: BuilderDocument;
  selectedId: string | null;
  open: boolean;
  /** Start and finish one undo step. */
  onBegin(): void;
  onApply(edit: (start: BuilderDocument) => BuilderDocument): void;
  onEnd(): void;
}

type LimitStatus = "running" | "done" | "uncertain" | "failed" | null;

/** State of the joint panel; shared by its mobile and desktop buttons. */
export function useJoints({ document, selectedId, open, onBegin, onApply, onEnd }: JointOptions) {
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  const [scope, setScope] = useState<JointScope>("side");
  const [draft, setDraft] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [limitStatus, setLimitStatus] = useState<LimitStatus>(null);
  const gesture = useRef<{ view: JointView; ids: string[] } | null>(null);
  const cache = useRef<JointView[]>([]);
  const search = useRef<AbortController | null>(null);

  const views = useMemo(() => {
    // Keep the joint fixed while dragging; its own rotation must not move the axis.
    if (gesture.current) return cache.current;
    cache.current = open && selectedId ? jointViews(document, selectedId) : [];
    return cache.current;
  }, [open, selectedId, document.id, document.imported, document.bricks, document.joints, revision]);

  const view = views.find(entry => entry.key === chosenKey) ?? views[0] ?? null;
  const partAvailable = !!view && view.side.length > 1 &&
    (selectedId === view.setting.first || selectedId === view.setting.second);
  const activeScope: JointScope = scope === "part" && !partAvailable ? "side" : scope;
  const ids = view && selectedId ? jointScopeIds(view, activeScope, selectedId) : [];

  // A running search belongs to exactly this pose and these parts.
  useEffect(() => {
    return () => search.current?.abort();
  }, [open, selectedId, document.imported, document.bricks, view?.key, activeScope]);
  useEffect(() => setLimitStatus(null), [open, selectedId, view?.key, activeScope]);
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
    if (gesture.current || !view) return;
    search.current?.abort();
    onBegin();
    gesture.current = { view, ids };
  };
  const turn = (angle: number) => {
    const current = gesture.current;
    if (!current || !Number.isFinite(angle)) return;
    const next = clampAngle(angle, current.view.setting.min, current.view.setting.max);
    setDraft(next);
    onApply(start => setJointAngle(start, current.view, current.ids, next));
  };

  const point = view?.point.toArray(), axis = view?.axis.toArray();
  const markerKey = point && axis ? [...point, ...axis].join(",") : "";
  const marker = useMemo<JointAxisMarker | null>(() => point && axis ? { point, axis } : null, [markerKey]);

  return {
    views, view, marker, ids, partAvailable,
    scope: activeScope,
    angle: draft ?? view?.angle ?? 0,
    limitStatus,
    choose: (key: string) => { finish(); setChosenKey(key); },
    setScope: (next: JointScope) => { finish(); setScope(next); },
    begin, turn, finish,
    set: (angle: number) => { begin(); turn(angle); finish(); },
    setLimits: (min: number, max: number) => {
      if (!view) return;
      setLimitStatus(null);
      onApply(start => setJointLimits(start, view, min, max));
    },
    detectLimits: async () => {
      if (!view || !ids.length) return;
      search.current?.abort();
      const controller = search.current = new AbortController();
      setLimitStatus("running");
      try {
        // Let the progress text appear before the first heavy check.
        await new Promise(resolve => setTimeout(resolve));
        const limits = await detectJointLimits(document, view, ids, controller.signal);
        if (controller.signal.aborted) return;
        onApply(start => setJointLimits(start, view, limits.min, limits.max));
        setLimitStatus(limits.uncertain ? "uncertain" : "done");
      } catch {
        if (!controller.signal.aborted) setLimitStatus("failed");
      }
    },
  };
}

export type Joints = ReturnType<typeof useJoints>;

function LimitInput({ label, value, testId, onCommit }: {
  label: string; value: number; testId: string; onCommit(value: number): void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const next = Number(text);
    setText(String(value));
    if (text.trim() && Number.isFinite(next) && next !== value) onCommit(next);
  };
  return <label>
    <span>{label}</span>
    <input type="number" inputMode="numeric" min={-180} max={180} value={text} data-testid={testId}
      onChange={event => setText(event.currentTarget.value)} onBlur={commit}
      onKeyDown={event => { if (event.key === "Enter") commit(); }} />
  </label>;
}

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
  const { view } = joints;

  if (locked) return <div className="tilt-controls joint-controls">
    <button type="button" className="tilt-controls-toggle joint-controls-toggle" data-premium-locked="true"
      aria-label={t("joint.premiumRequired")} title={t("joint.premiumRequired")}
      data-testid="button-joint-controls" onClick={onLocked}>
      <CONTROL_SYMBOLS.joint size={17} aria-hidden="true" />
      <Star className="submodel-toggle-badge" size={12} aria-hidden="true" />
    </button>
  </div>;

  const degrees = Math.round(joints.angle * 10) / 10;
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
      {!open ? null : !view ? <small role="status" data-testid="joint-none">{t("joint.none")}</small> : <>
        <label className="tilt-anchor-control">
          <span>{t("joint.pivot")}</span>
          <select aria-label={t("joint.pivot")} value={view.key} data-testid="select-joint"
            onChange={event => joints.choose(event.currentTarget.value)}>
            {joints.views.map((entry, index) => <option key={entry.key} value={entry.key}>
              {index + 1} · {t(`joint.kind.${entry.kind}`)} ({entry.point.toArray().map(value => Math.round(value * 10) / 10).join(", ")})
            </option>)}
          </select>
        </label>
        <label className="tilt-anchor-control">
          <span>{t("joint.scope")}</span>
          <select aria-label={t("joint.scope")} value={joints.scope} data-testid="select-joint-scope"
            onChange={event => joints.setScope(event.currentTarget.value as JointScope)}>
            <option value="side">{t("joint.scope.side", { count: view.side.length })}</option>
            <option value="other">{t("joint.scope.other", { count: view.other.length })}</option>
            {joints.partAvailable && <option value="part">{t("joint.scope.part")}</option>}
          </select>
        </label>
        <div className="tilt-axis-control">
          <label htmlFor={`${id}-angle`}>{t("joint.angle")}</label>
          <input id={`${id}-angle`} type="range" step="1" min={view.setting.min} max={view.setting.max}
            value={degrees} data-testid="slider-joint-angle" aria-valuetext={t("tilt.degrees", { degrees })}
            onPointerDown={joints.begin} onPointerUp={joints.finish} onPointerCancel={joints.finish}
            onKeyUp={joints.finish} onBlur={joints.finish}
            onChange={event => { joints.begin(); joints.turn(Number(event.currentTarget.value)); }} />
          <output htmlFor={`${id}-angle`} data-testid="value-joint-angle">{degrees}°</output>
          <div className="tilt-rotation-detents joint-steps">
            {[-15, -1, 1, 15].map(step => <button key={step} type="button" data-testid={`button-joint-step-${step}`}
              aria-label={t("joint.step", { degrees: step })}
              onClick={() => joints.set(joints.angle + step)}>{step > 0 ? `+${step}` : step}°</button>)}
            <button type="button" data-testid="button-joint-zero" onClick={() => joints.set(0)}>0°</button>
          </div>
        </div>
        <fieldset className="joint-limits">
          <legend>{t("joint.limits")}</legend>
          <LimitInput label={t("joint.min")} value={view.setting.min} testId="input-joint-min"
            onCommit={value => joints.setLimits(value, view.setting.max)} />
          <LimitInput label={t("joint.max")} value={view.setting.max} testId="input-joint-max"
            onCommit={value => joints.setLimits(view.setting.min, value)} />
          <button type="button" data-testid="button-joint-detect" disabled={joints.limitStatus === "running"}
            onClick={() => void joints.detectLimits()}>{t("joint.detect")}</button>
          <button type="button" data-testid="button-joint-reset-limits"
            onClick={() => joints.setLimits(-180, 180)}>{t("joint.resetLimits")}</button>
        </fieldset>
        {joints.limitStatus && <small role="status" data-testid="joint-limit-status">
          {t(`joint.status.${joints.limitStatus}`)}
        </small>}
      </>}
    </DraggablePanel>
  </div>;
}
