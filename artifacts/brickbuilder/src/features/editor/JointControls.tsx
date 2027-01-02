import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Star } from "lucide-react";
import "./tilt-controls.css";
import "./joint-controls.css";
import { useI18n } from "@/i18n/I18nProvider";
import { CONTROL_SYMBOLS } from "@/features/engine/control-symbols";
import { jointViewSteps, jointViews, type JointView } from "@/features/connections/joints";
import { splitAssembly } from "@/features/connections/joint-assembly";
import { detectJointLimits } from "@/features/engine/joint-limits";
import type { BuilderDocument } from "./model";
import { clampAngle, jointScopeIds, setJointAngle, type JointScope } from "./joint-edit";
import DraggablePanel from "./DraggablePanel";
import { runStepsInSlices } from "@/lib/time-slices";

/** As far as the scale reaches while the stops are still unknown. */
const FULL_TURN = { min: -180, max: 180 };
const JOINT_ANGLE_PRESETS = [-90, -45, 0, 45, 90] as const;

export interface JointAxisMarker {
  point: [number, number, number];
  axis: [number, number, number];
}

const NO_VIEWS: JointView[] = [];

interface FoundJoints extends Pick<BuilderDocument, "id" | "bricks" | "imported" | "joints"> {
  selectedId: string;
  revision: number;
  views: JointView[];
  /** Joint just turned: its view already fits, the others wait for the new search. */
  turnedKey?: string;
}

interface Gesture {
  view: JointView;
  ids: string[];
  scale: { min: number; max: number };
  turned?: { document: BuilderDocument; angle: number };
}

/** A running search for the stops of a joint, with the model it stands for after own turns. */
interface LimitCheck extends Pick<BuilderDocument, "bricks" | "imported"> {
  key: string;
  view: JointView;
  ids: string[];
  selectedId: string;
  controller: AbortController;
  finished: Promise<void>;
  /** Set during the search, so it still has to be confirmed. */
  angle?: number;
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
  /** Change the last edit without an undo step of its own. */
  onCorrect(edit: (current: BuilderDocument) => BuilderDocument): void;
}

/** State of the joint panel; shared by its mobile and desktop buttons. */
export function useJoints({ document, selectedId, enabled, open, onBegin, onApply, onEnd, onCorrect }: JointOptions) {
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  const [scope, setScope] = useState<JointScope>("side");
  const [draft, setDraft] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const gesture = useRef<Gesture | null>(null);
  const check = useRef<LimitCheck | null>(null);
  const [corrected, setCorrected] = useState<{ from: number; to: number } | null>(null);
  const shown = useRef<JointView[]>(NO_VIEWS);
  const found = useRef<FoundJoints | null>(null);
  const [searches, setSearches] = useState(0);
  const [limits, setLimits] = useState<{
    key: string;
    bricks: BuilderDocument["bricks"];
    imported: BuilderDocument["imported"];
    min: number;
    max: number;
  } | null>(null);
  const [progress, setProgress] = useState(0);
  /** Geometry produced by turning the shown joint; turning it does not move its stops. */
  const turned = useRef<Pick<BuilderDocument, "bricks" | "imported"> & { angle: number } | null>(null);

  const searched = enabled ? selectedId : null;
  const fitsModel = (value: FoundJoints | null): value is FoundJoints => !!value &&
    value.selectedId === searched && value.id === document.id &&
    value.imported === document.imported && value.bricks === document.bricks && value.joints === document.joints;
  const isCurrent = (value: FoundJoints | null): value is FoundJoints =>
    fitsModel(value) && value.revision === revision && !value.turnedKey;
  const keep = (id: string, views: JointView[]) => {
    const { bricks, imported, joints } = document;
    found.current = { id: document.id, bricks, imported, joints, selectedId: id, revision, views };
  };
  const views = useMemo(() => {
    // Keep the joint fixed while dragging; its own rotation must not move the axis.
    if (gesture.current) return shown.current;
    // After an edit, the button and the panel stay until the new search has finished.
    const isKnown = () => found.current?.id === document.id && found.current.selectedId === searched;
    // The open panel needs the joint of a newly selected part at once.
    if (searched && open && !isKnown()) keep(searched, jointViews(document, searched));
    const known = searched && isKnown();
    shown.current = known ? found.current!.views : NO_VIEWS;
    return shown.current;
  }, [searched, open, document.id, document.imported, document.bricks, document.joints, revision, searches]);
  const upToDate = !!gesture.current || isCurrent(found.current);
  useEffect(() => {
    if (!searched || gesture.current || isCurrent(found.current)) return;
    const controller = new AbortController();
    void runStepsInSlices(jointViewSteps(document, searched), controller.signal).then(result => {
      if (!result) return;
      keep(searched, result);
      setSearches(value => value + 1);
    }).catch(error => console.error("Joint search failed", error));
    return () => controller.abort();
  }, [searched, open, document.id, document.imported, document.bricks, document.joints, revision]);
  const view = views.find(entry => entry.key === chosenKey) ?? views[0] ?? null;
  /** The view fits the model, so the joint can be shown and turned. */
  const settled = upToDate || !!view && fitsModel(found.current) && found.current.turnedKey === view.key;
  const partAvailable = !!view && view.side.length > 1 &&
    (selectedId === view.setting.first || selectedId === view.setting.second);
  const activeScope: JointScope = scope === "part" && !partAvailable ? "side" : scope;
  const ids = view && selectedId ? jointScopeIds(view, activeScope, selectedId) : [];

  // The joint stops where parts would collide. Turning it does not move that
  // stop, so only other changes to the model need a new search.
  const limitKey = open && view && selectedId && settled
    ? [document.id, selectedId, view.key, activeScope].join("|") : "";
  // Invalidate the previous result during render, before the recalculation
  // effect runs. Otherwise a preset from the old geometry can still be used.
  // The own turn must stay valid in this very render: a slider that is disabled
  // even briefly loses the drag.
  const ownTurn = turned.current?.bricks === document.bricks &&
    turned.current.imported === document.imported;
  const range = limits?.key === limitKey && (ownTurn ||
    limits.bricks === document.bricks && limits.imported === document.imported) ? limits : null;
  const latest = useRef({ document, searched, onApply, onCorrect });
  latest.current = { document, searched, onApply, onCorrect };

  /** Go on with a joint that was just turned while the search for all joints runs in the background. */
  const continueWith = (id: string, next: BuilderDocument, turnedView: JointView, angle: number) => {
    // Turning moves neither the pivot nor the axis of this joint.
    const { bricks, imported, joints } = next;
    found.current = {
      id: next.id, bricks, imported, joints, selectedId: id, revision, turnedKey: turnedView.key,
      views: shown.current.map(entry => entry.key !== turnedView.key ? entry
        : { ...turnedView, saved: true, angle, split: undefined }),
    };
    setRevision(value => value + 1);
  };
  /** The joint can be turned before its stops are known; it goes back to the last free angle if it went too far. */
  const correct = (done: LimitCheck, min: number, max: number) => {
    const { document: current, searched: shownId } = latest.current;
    if (done.angle === undefined || done.bricks !== current.bricks || done.imported !== current.imported) return;
    const free = clampAngle(done.angle, min, max);
    if (Math.abs(free - done.angle) < 0.05) return;
    setCorrected({ from: done.angle, to: free });
    const active = gesture.current;
    if (active) {
      if (active.view.key === done.view.key) apply(active, free);
      return;
    }
    const turnedView = { ...done.view, angle: done.angle, split: undefined };
    latest.current.onCorrect(document => {
      const next = setJointAngle(document, turnedView, done.ids, free);
      if (shownId === done.selectedId) {
        turned.current = { bricks: next.bricks, imported: next.imported, angle: free };
        continueWith(shownId, next, turnedView, free);
      }
      return next;
    });
  };
  const correctRef = useRef(correct);
  correctRef.current = correct;
  useEffect(() => {
    const own = ownTurn ? turned.current : null;
    turned.current = null;
    const pending = check.current;
    if (pending && own && pending.key === limitKey) {
      Object.assign(pending, { bricks: document.bricks, imported: document.imported, angle: own.angle });
    }
    const unconfirmed = !!pending && pending.angle !== undefined &&
      pending.bricks === document.bricks && pending.imported === document.imported;
    // An angle set during the check is still confirmed after the panel was closed.
    if (pending && (unconfirmed && !limitKey || pending.key === limitKey &&
      pending.bricks === document.bricks && pending.imported === document.imported)) return;
    if (!unconfirmed) pending?.controller.abort();
    if (!limitKey || !view || !selectedId) return;
    if (own && range) {
      setLimits({ ...range, bricks: document.bricks, imported: document.imported });
      return;
    }
    if (limits?.key === limitKey && limits.bricks === document.bricks && limits.imported === document.imported) return;
    const { bricks, imported } = document;
    const mine: LimitCheck = {
      key: limitKey, bricks, imported, view, ids, selectedId, controller: new AbortController(), finished: Promise.resolve(),
    };
    const { signal } = mine.controller;
    check.current = mine;
    const source = view.split ? splitAssembly(document, view.split)?.document ?? document : document;
    const done = (min: number, max: number) => {
      if (signal.aborted) return;
      if (check.current === mine) {
        check.current = null;
        setLimits({ key: limitKey, bricks: mine.bricks, imported: mine.imported, min, max });
      }
      correctRef.current(mine, min, max);
    };
    setLimits(null);
    setProgress(0);
    const earlier = unconfirmed ? pending.finished : Promise.resolve();
    // Let the notice appear before the first heavy check.
    mine.finished = earlier.then(() => new Promise(resolve => setTimeout(resolve, 30))).then(() => {
      if (signal.aborted) return;
      return detectJointLimits(source, view, ids, signal, fraction => {
        if (!signal.aborted) setProgress(Math.round(fraction * 100));
      }).then(found => done(found.min, found.max), () => done(-180, 180));
    });
  }, [limitKey, document.imported, document.bricks]);
  useEffect(() => () => { check.current?.controller.abort(); check.current = null; }, []);
  useEffect(() => { setScope("side"); setChosenKey(null); }, [selectedId]);
  useEffect(() => {
    if (!corrected) return;
    const timer = setTimeout(() => setCorrected(null), 7000);
    return () => clearTimeout(timer);
  }, [corrected]);

  const finish = () => {
    const done = gesture.current;
    if (!done) return;
    gesture.current = null;
    onEnd();
    setDraft(null);
    if (done.turned && searched) continueWith(searched, done.turned.document, done.view, done.turned.angle);
  };
  useEffect(() => { if (!open) finish(); }, [open]);

  const begin = () => {
    if (gesture.current || !view || !limitKey) return;
    setCorrected(null);
    onBegin();
    // The slider keeps its scale under the finger, even if the stops are found meanwhile.
    gesture.current = { view, ids, scale: range ?? FULL_TURN };
  };
  const apply = (current: Gesture, next: number) => {
    setDraft(next);
    latest.current.onApply(start => {
      const document = setJointAngle(start, current.view, current.ids, next);
      current.turned = { document, angle: next };
      turned.current = { bricks: document.bricks, imported: document.imported, angle: next };
      return document;
    });
  };
  const turn = (angle: number) => {
    const current = gesture.current;
    if (!current || !Number.isFinite(angle)) return;
    const { min, max } = range ?? FULL_TURN;
    apply(current, clampAngle(angle, min, max));
  };

  const point = view?.point.toArray(), axis = view?.axis.toArray();
  const markerKey = point && axis ? [...point, ...axis].join(",") : "";
  const marker = useMemo<JointAxisMarker | null>(() => point && axis && settled ? { point, axis } : null,
    [markerKey, settled]);

  return {
    views, view, marker, ids, partAvailable, range, progress,
    // After an undo or another turn the notice would name the wrong angle.
    corrected: corrected && Math.abs((draft ?? view?.angle ?? 0) - corrected.to) < 0.5 ? corrected : null,
    /** The angle can be set, also while the stops are still being searched. */
    adjustable: !!limitKey,
    scale: gesture.current?.scale ?? range ?? FULL_TURN,
    scope: activeScope,
    angle: draft ?? view?.angle ?? 0,
    choose: (key: string) => { finish(); setChosenKey(key); },
    setScope: (next: JointScope) => { finish(); setScope(next); },
    begin, turn, finish,
    set: (angle: number) => { begin(); turn(angle); finish(); },
  };
}

export type Joints = ReturnType<typeof useJoints>;

function pivotText(view: JointView) {
  return view.point.toArray().map(value => Math.round(value * 10) / 10).join(", ");
}

function sharesPivot(view: JointView, views: JointView[]) {
  const { first, second } = view.setting;
  return views.some(other => other !== view && other.kind === view.kind &&
    ((other.setting.first === first && other.setting.second === second) ||
      (other.setting.first === second && other.setting.second === first)) &&
    pivotText(other) === pivotText(view) && !other.axis.equals(view.axis));
}

function axisDirection(axis: JointView["axis"], locale: string) {
  const components = axis.toArray().map(value => Math.round(value * 1000) / 1000);
  const labels = ["X", "Y", "Z"];
  const aligned = components.findIndex(value => Math.abs(value) === 1);
  if (aligned >= 0 && components.filter(Boolean).length === 1) {
    return (components[aligned] < 0 ? "−" : "") + labels[aligned];
  }
  // A rotated reference part can have two axes with the same dominant component.
  return components.map((value, i) => value ? `${labels[i]} ${value.toLocaleString(locale)}` : "")
    .filter(Boolean).join(" ");
}

export default function JointControls({
  joints, open, onOpenChange, locked, onLocked, darkMode = false, portalOnMobile = false, label,
}: {
  joints: Joints;
  open: boolean;
  onOpenChange(open: boolean): void;
  locked: boolean;
  onLocked(): void;
  darkMode?: boolean;
  portalOnMobile?: boolean;
  /** Short word below the symbol, where there is no other text for it. */
  label?: string;
}) {
  const { t, locale } = useI18n();
  const id = useId().replace(/:/g, "");
  const { view, range } = joints;
  if (!view) return null;

  if (locked) return <div className="tilt-controls joint-controls">
    <button type="button" className="tilt-controls-toggle joint-controls-toggle" data-premium-locked="true"
      aria-label={t("joint.premiumRequired")} title={t("joint.premiumRequired")}
      data-testid="button-joint-controls" onClick={onLocked}>
      <CONTROL_SYMBOLS.joint size={17} aria-hidden="true" />
      {label && <span className="mobile-action-label">{label}</span>}
      <Star className="submodel-toggle-badge" size={12} aria-hidden="true" />
    </button>
  </div>;

  const degrees = Math.round(joints.angle * 10) / 10;
  // Parts in the way on both sides: there is nothing to adjust.
  const reach = range ?? FULL_TURN;
  const blocked = !!range && range.max - range.min < 1;
  return <div className="tilt-controls joint-controls" data-open={open}>
    <button type="button" className={`tilt-controls-toggle joint-controls-toggle${open ? " is-open" : ""}`}
      aria-label={t("joint.open")} title={t("joint.title")} aria-expanded={open} aria-controls={`joint-panel-${id}`}
      data-testid="button-joint-controls" onClick={() => onOpenChange(!open)}>
      <CONTROL_SYMBOLS.joint size={17} aria-hidden="true" />
      {label && <span className="mobile-action-label">{label}</span>}
    </button>
    <DraggablePanel className={`tilt-panel joint-panel${darkMode ? " is-dark" : ""}`} panelId={`joint-panel-${id}`}
      title={t("joint.title")} headingClassName="tilt-panel-heading" handleTestId="button-move-joint-panel"
      testId="joint-panel" portalOnMobile={portalOnMobile} hidden={!open}
      onClose={() => onOpenChange(false)} closeTestId="button-close-joints">
      {open && <>
        {joints.views.length > 1 && <label className="tilt-anchor-control">
            <span>{t("joint.pivot")}</span>
            <select aria-label={t("joint.pivot")} value={view.key} data-testid="select-joint"
              onChange={event => joints.choose(event.currentTarget.value)}>
              {joints.views.map((entry, index) => <option key={entry.key} value={entry.key}>
                {index + 1} · {sharesPivot(entry, joints.views) &&
                  `${t("joint.axis", { direction: axisDirection(entry.axis, locale) })} · `}
                {t(`joint.kind.${entry.kind}`)} {entry.partNames && `${entry.partNames.join(" ↔ ")} `}({pivotText(entry)})
              </option>)}
            </select>
          </label>}
        {view.partNames && <span className="joint-part-names" data-testid="joint-part-names">
          {view.partNames.join(" ↔ ")}
        </span>}
        <label className="tilt-anchor-control">
          <span>{t("joint.scope")}</span>
          <select aria-label={t("joint.scope")} value={joints.scope} data-testid="select-joint-scope"
            onChange={event => joints.setScope(event.currentTarget.value as JointScope)}>
            <option value="side">{t("joint.scope.side", { count: view.side.length })}</option>
            <option value="other">{t("joint.scope.other", { count: view.other.length })}</option>
            {joints.partAvailable && <option value="part">{t("joint.scope.part")}</option>}
          </select>
        </label>
        {blocked ? <div className="joint-checking" role="status" data-testid="joint-blocked">
          <strong>{t("joint.blocked")}</strong>
        </div> : <div className="tilt-axis-control">
          <label htmlFor={`${id}-angle`}>{t("joint.angle")}</label>
          <input id={`${id}-angle`} type="range" step="1" disabled={!joints.adjustable}
            min={joints.scale.min} max={joints.scale.max}
            value={degrees} data-testid="slider-joint-angle" aria-valuetext={t("tilt.degrees", { degrees })}
            onPointerDown={joints.begin} onPointerUp={joints.finish} onPointerCancel={joints.finish}
            onKeyUp={joints.finish} onBlur={joints.finish}
            onChange={event => { joints.begin(); joints.turn(Number(event.currentTarget.value)); }} />
          <output htmlFor={`${id}-angle`} data-testid="value-joint-angle">{degrees}°</output>
          <div className="joint-preset-control">
            <span>{t("joint.presets")}</span>
            <div className="joint-presets" role="group" aria-label={t("joint.presets")} data-testid="joint-presets">
              {JOINT_ANGLE_PRESETS
                .filter(angle => !range || angle >= range.min && angle <= range.max)
                .map(angle => <button key={angle} type="button" data-testid={`button-joint-preset-${angle}`}
                  aria-label={t("joint.preset", { degrees: angle })}
                  aria-pressed={Math.abs(joints.angle - angle) < 0.05}
                  disabled={!joints.adjustable || Math.abs(joints.angle - angle) < 0.05}
                  onClick={() => joints.set(angle)}>{angle}°</button>)}
            </div>
          </div>
          <div className="tilt-rotation-detents joint-steps">
            {[-15, -1, 1, 15]
              // A step wider than the joint can swing from 0° is pointless.
              .filter(step => !range || Math.abs(step) <= Math.max(-range.min, range.max))
              .map(step => <button key={step} type="button" data-testid={`button-joint-step-${step}`}
              aria-label={t("joint.step", { degrees: step })}
              disabled={!joints.adjustable || (step > 0 ? joints.angle >= reach.max : joints.angle <= reach.min)}
              onClick={() => joints.set(joints.angle + step)}>{step > 0 ? `+${step}` : step}°</button>)}
          </div>
          {/* Always the same height, so that the controls stay under the finger. */}
          {range
            ? <p className="joint-status" data-testid="joint-range">{range.min <= -180 && range.max >= 180
              ? t("joint.range.free") : t("joint.range", { min: Math.round(range.min), max: Math.round(range.max) })}</p>
            : <p className="joint-status" role="status" data-testid="joint-checking">
              {t("joint.checking", { percent: joints.progress })}
              <progress max={100} value={joints.progress} aria-hidden="true" />
            </p>}
        </div>}
      </>}
    </DraggablePanel>
  </div>;
}
