import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Star } from "lucide-react";
import "./tilt-controls.css";
import "./joint-controls.css";
import { useI18n } from "@/i18n/I18nProvider";
import { CONTROL_SYMBOLS } from "@/features/engine/control-symbols";
import { DialogCloseButton } from "@/components/ui/dialog";
import { jointViewSteps, jointViews, type JointView } from "@/features/connections/joints";
import { splitAssembly } from "@/features/connections/joint-assembly";
import { detectJointLimits } from "@/features/engine/joint-limits";
import type { BuilderDocument } from "./model";
import { clampAngle, jointScopeIds, setJointAngle, type JointScope } from "./joint-edit";
import DraggablePanel from "./DraggablePanel";
import { runStepsInSlices } from "@/lib/time-slices";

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
  const gesture = useRef<{
    view: JointView; ids: string[]; turned?: { document: BuilderDocument; angle: number };
  } | null>(null);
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
  const turned = useRef<Pick<BuilderDocument, "bricks" | "imported"> | null>(null);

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
  useEffect(() => {
    turned.current = null;
    if (!limitKey || !view) return;
    if (ownTurn && range) {
      setLimits({ ...range, bricks: document.bricks, imported: document.imported });
      return;
    }
    const controller = new AbortController();
    const source = view.split ? splitAssembly(document, view.split)?.document ?? document : document;
    const done = (min: number, max: number) => {
      if (!controller.signal.aborted) {
        setLimits({ key: limitKey, bricks: document.bricks, imported: document.imported, min, max });
      }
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
    const done = gesture.current;
    if (!done) return;
    gesture.current = null;
    onEnd();
    setDraft(null);
    if (!done.turned || !searched) return;
    // Turning moves neither the pivot nor the axis of this joint. The panel can
    // go on with it while the search for all joints runs in the background.
    const { bricks, imported, joints } = done.turned.document;
    found.current = {
      id: document.id, bricks, imported, joints, selectedId: searched, revision,
      turnedKey: done.view.key,
      views: shown.current.map(entry => entry.key !== done.view.key ? entry
        : { ...done.view, saved: true, angle: done.turned!.angle, split: undefined }),
    };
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
    setDraft(next);
    onApply(start => {
      const document = setJointAngle(start, current.view, current.ids, next);
      current.turned = { document, angle: next };
      return turned.current = document;
    });
  };

  const point = view?.point.toArray(), axis = view?.axis.toArray();
  const markerKey = point && axis ? [...point, ...axis].join(",") : "";
  const marker = useMemo<JointAxisMarker | null>(() => point && axis && settled ? { point, axis } : null,
    [markerKey, settled]);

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
  const { t, locale } = useI18n();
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
          <div className="joint-preset-control">
            <span>{t("joint.presets")}</span>
            <div className="joint-presets" role="group" aria-label={t("joint.presets")} data-testid="joint-presets">
              {JOINT_ANGLE_PRESETS
                .filter(angle => !range || angle >= range.min && angle <= range.max)
                .map(angle => <button key={angle} type="button" data-testid={`button-joint-preset-${angle}`}
                  aria-label={t("joint.preset", { degrees: angle })}
                  aria-pressed={Math.abs(joints.angle - angle) < 0.05}
                  disabled={!range || Math.abs(joints.angle - angle) < 0.05}
                  onClick={() => joints.set(angle)}>{angle}°</button>)}
            </div>
          </div>
          <div className="tilt-rotation-detents joint-steps">
            {[-15, -1, 1, 15]
              // A step wider than the joint can swing from 0° is pointless.
              .filter(step => !range || Math.abs(step) <= Math.max(-range.min, range.max))
              .map(step => <button key={step} type="button" data-testid={`button-joint-step-${step}`}
              aria-label={t("joint.step", { degrees: step })}
              disabled={!range || (step > 0 ? joints.angle >= range.max : joints.angle <= range.min)}
              onClick={() => joints.set(joints.angle + step)}>{step > 0 ? `+${step}` : step}°</button>)}
          </div>
        </div>}
      </>}
    </DraggablePanel>
  </div>;
}
