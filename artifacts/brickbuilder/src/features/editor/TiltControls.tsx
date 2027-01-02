import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import "./tilt-controls.css";
import { useI18n } from "@/i18n/I18nProvider";
import type { RotationAnchor } from "@/features/connections/rotation-anchors";
import DraggablePanel from "./DraggablePanel";
import { CONTROL_SYMBOLS } from "@/features/engine/control-symbols";

type SliderAxis = "y" | "x" | "z";
const ROTATION_DETENTS = [90, 180, 270] as const;
const TILT_DETENTS = [-135, -90, -45, 0, 45, 90, 135] as const;
const ROTATION_DETENT_CAPTURE_DEGREES = 3;

function normalizeRotationY(angle: number): number {
  const clamped = Math.max(0, Math.min(360, Math.round(angle)));
  return clamped % 360;
}

export function snapRotationDetent(angle: number): number {
  const rounded = Math.round(angle);
  return normalizeRotationY(ROTATION_DETENTS.find(detent =>
    Math.abs(rounded - detent) <= ROTATION_DETENT_CAPTURE_DEGREES) ?? rounded);
}

type TouchGesture = {
  axis: SliderAxis;
  x: number;
  y: number;
  startedAt: number;
  moved: boolean;
};
type SliderTap = { axis: SliderAxis; x: number; y: number; at: number };

export default function TiltControls({
  rotationY = 0,
  onRotate,
  onRotateStart,
  onRotateEnd,
  tiltX,
  tiltZ,
  onTilt,
  onOpenChange,
  open,
  darkMode = false,
  portalOnMobile = false,
  label,
  anchors = [],
  rotationPivot,
  onPivotChange,
}: {
  rotationY?: number;
  onRotate?(angle: number): void;
  onRotateStart?(axis?: SliderAxis): void;
  onRotateEnd?(axis?: SliderAxis): void;
  tiltX: number;
  tiltZ: number;
  onTilt(axis: "x" | "z", angle: number): void;
  onOpenChange?(open: boolean): void;
  open?: boolean;
  darkMode?: boolean;
  portalOnMobile?: boolean;
  /** Short word below the symbol, where there is no other text for it. */
  label?: string;
  anchors?: RotationAnchor[];
  rotationPivot?: [number, number, number] | null;
  onPivotChange?(pivot: [number, number, number] | null): void;
}) {
  const { t } = useI18n();
  const controlId = useId().replace(/:/g, "");
  const gesture = useRef<TouchGesture | null>(null);
  const lastTap = useRef<SliderTap | null>(null);
  const lastReset = useRef<{ axis: SliderAxis; at: number } | null>(null);
  const activeEditAxis = useRef<SliderAxis | null>(null);
  const keyboardEditAxis = useRef<SliderAxis | null>(null);
  const [draftAngle, setDraftAngle] = useState<{ axis: SliderAxis; value: number } | null>(null);
  const [shownAxis, setShownAxis] = useState<SliderAxis>("y");
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = open ?? internalOpen;
  const currentRotationY = normalizeRotationY(rotationY);
  const shownRotationY = draftAngle?.axis === "y" ? normalizeRotationY(draftAngle.value) : currentRotationY;
  const shownTiltX = draftAngle?.axis === "x" ? draftAngle.value : tiltX;
  const shownTiltZ = draftAngle?.axis === "z" ? draftAngle.value : tiltZ;

  useEffect(() => {
    if (!activeEditAxis.current) setDraftAngle(null);
  }, [rotationY, tiltX, tiltZ]);

  const beginEdit = (axis: SliderAxis) => {
    if (activeEditAxis.current) return;
    activeEditAxis.current = axis;
    const value = axis === "y" ? currentRotationY : axis === "x" ? tiltX : tiltZ;
    setDraftAngle({ axis, value });
    onRotateStart?.(axis);
  };

  const finishEdit = (axis: SliderAxis) => {
    if (activeEditAxis.current !== axis) return;
    activeEditAxis.current = null;
    onRotateEnd?.(axis);
    setDraftAngle(current => current?.axis === axis ? null : current);
  };

  const setMenuOpen = (next: boolean) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  const reset = (axis: SliderAxis) => {
    lastReset.current = { axis, at: performance.now() };
    beginEdit(axis);
    if (axis === "y") onRotate?.(0);
    else onTilt(axis, 0);
    finishEdit(axis);
  };

  const beginTouch = (axis: SliderAxis, event: ReactPointerEvent<HTMLInputElement>) => {
    if (event.pointerType !== "touch") return;
    gesture.current = { axis, x: event.clientX, y: event.clientY, startedAt: performance.now(), moved: false };
  };

  const moveTouch = (axis: SliderAxis, event: ReactPointerEvent<HTMLInputElement>) => {
    const current = gesture.current;
    if (!current || current.axis !== axis) return;
    if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > 12) current.moved = true;
  };

  const endTouch = (axis: SliderAxis, event: ReactPointerEvent<HTMLInputElement>) => {
    const current = gesture.current;
    gesture.current = null;
    if (!current || current.axis !== axis) return;
    if (current.moved || performance.now() - current.startedAt > 400) {
      lastTap.current = null;
      return;
    }

    const now = performance.now();
    const previous = lastTap.current;
    if (previous && previous.axis === axis && now - previous.at <= 420 &&
      Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= 32) {
      event.preventDefault();
      lastTap.current = null;
      reset(axis);
      return;
    }
    lastTap.current = { axis, x: event.clientX, y: event.clientY, at: now };
  };

  const endTouchSequence = () => { gesture.current = null; lastTap.current = null; };

  const doubleClick = (axis: SliderAxis, event: ReactMouseEvent<HTMLInputElement>) => {
    const previousReset = lastReset.current;
    if (previousReset?.axis === axis && performance.now() - previousReset.at < 500) return;
    event.preventDefault();
    reset(axis);
  };

  const adjustRotation = (raw: string) => {
    const angle = Number(raw);
    if (Number.isFinite(angle)) {
      const next = snapRotationDetent(angle);
      if (activeEditAxis.current === "y") setDraftAngle({ axis: "y", value: next });
      onRotate?.(next);
    }
  };

  const turn = (degrees: -90 | 90) => {
    const angle = (Math.round(shownRotationY) + degrees + 360) % 360;
    beginEdit("y");
    setDraftAngle({ axis: "y", value: angle });
    onRotate?.(angle);
    finishEdit("y");
  };

  const adjustTilt = (axis: "x" | "z", raw: string) => {
    const angle = Number(raw);
    if (Number.isFinite(angle)) {
      const next = Math.max(-180, Math.min(179, Math.round(angle)));
      if (activeEditAxis.current === axis) setDraftAngle({ axis, value: next });
      onTilt(axis, next);
    }
  };

  const setTiltDetent = (axis: "x" | "z", angle: typeof TILT_DETENTS[number]) => {
    beginEdit(axis);
    setDraftAngle({ axis, value: angle });
    onTilt(axis, angle);
    finishEdit(axis);
  };

  const sliderEvents = (axis: SliderAxis) => ({
    onPointerDown: (event: ReactPointerEvent<HTMLInputElement>) => {
      beginTouch(axis, event);
      beginEdit(axis);
    },
    onPointerMove: (event: ReactPointerEvent<HTMLInputElement>) => moveTouch(axis, event),
    onPointerUp: (event: ReactPointerEvent<HTMLInputElement>) => {
      endTouch(axis, event);
      finishEdit(axis);
    },
    onPointerCancel: () => {
      endTouchSequence();
      finishEdit(axis);
    },
    onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) return;
      if (keyboardEditAxis.current === axis) return;
      keyboardEditAxis.current = axis;
      beginEdit(axis);
    },
    onKeyUp: () => {
      if (keyboardEditAxis.current !== axis) return;
      keyboardEditAxis.current = null;
      finishEdit(axis);
    },
    onBlur: () => {
      if (keyboardEditAxis.current !== axis) return;
      keyboardEditAxis.current = null;
      finishEdit(axis);
    },
    onDoubleClick: (event: ReactMouseEvent<HTMLInputElement>) => doubleClick(axis, event),
    title: t("tilt.reset"),
  });

  return (
    <div className="tilt-controls" data-open={isOpen} data-testid="tilt-controls-menu"
    >
      <button type="button" className={`tilt-controls-toggle${isOpen ? " is-open" : ""}`} aria-label={t("tilt.open")} title={t("tilt.title")}
        aria-expanded={isOpen} aria-controls={`tilt-panel-${controlId}`} data-testid="button-tilt-controls"
        onClick={() => setMenuOpen(!isOpen)}>
        <CONTROL_SYMBOLS.tilt size={17} aria-hidden="true" />
        {label && <span className="mobile-action-label">{label}</span>}
      </button>
      <DraggablePanel className={`tilt-panel${darkMode ? " is-dark" : ""}`} panelId={`tilt-panel-${controlId}`}
        title={t("tilt.title")} headingClassName="tilt-panel-heading"
        handleTestId="button-move-tilt-panel" portalOnMobile={portalOnMobile} hidden={!isOpen}
        onClose={() => setMenuOpen(false)} closeTestId="button-close-tilt-panel">
        <small className="tilt-range">{t("tilt.range")}</small>
        {anchors.length === 0 && <small className="tilt-anchor-only" data-testid="rotation-origin-only">
          {t("tilt.originOnly")}
        </small>}
        {anchors.length > 0 && <label className="tilt-anchor-control">
          <span>{t("tilt.anchor")}</span>
          <select aria-label={t("tilt.anchor")} value={rotationPivot
            ? anchors.find(anchor => anchor.id === rotationPivot.map(value => Math.round(value * 1000) / 1000).join(","))?.id ?? "origin"
            : "origin"}
            onChange={event => onPivotChange?.(anchors.find(anchor => anchor.id === event.currentTarget.value)?.position ?? null)}
            data-testid="select-rotation-anchor">
            <option value="origin">{t("tilt.origin")}</option>
            {anchors.map((anchor, index) => (
              <option key={anchor.id} value={anchor.id}>
                {t(`tilt.anchor.${anchor.family}`)} {index + 1} · ({anchor.position.map(value => Number(value.toFixed(2))).join(", ")})
              </option>
            ))}
          </select>
          <small className="tilt-anchor-source">{t("tilt.anchorSource")}</small>
        </label>}
        {/* On phones the panel shows one axis at a time, so that it stays flat. */}
        <div className="tilt-axis-tabs" role="group" aria-label={t("tilt.axes")}>
          {([["y", "tilt.rotation"], ["x", "tilt.x"], ["z", "tilt.z"]] as const).map(([axis, label]) => (
            <button key={axis} type="button" aria-pressed={shownAxis === axis} data-testid={`button-tilt-axis-${axis}`}
              onClick={() => setShownAxis(axis)}>{t(label)}</button>
          ))}
        </div>
        <div className="tilt-axis-control" data-axis="y" data-shown={shownAxis === "y" || undefined}>
          <label htmlFor={`${controlId}-slider-y`}>{t("tilt.rotation")}</label>
          <input
            id={`${controlId}-slider-y`}
            type="range"
            min="0"
            max="360"
            step="1"
            aria-label={t("tilt.rotation")}
            aria-valuetext={t("tilt.degrees", { degrees: Math.round(shownRotationY) })}
            data-testid="slider-rotation-y"
            value={Math.max(0, Math.min(360, Math.round(shownRotationY)))}
            onChange={event => adjustRotation(event.currentTarget.value)}
            {...sliderEvents("y")}
          />
          <output htmlFor={`${controlId}-slider-y`} data-testid="value-rotation-y">{Math.round(shownRotationY)}°</output>
          <div className="tilt-rotation-detents tilt-turn-buttons" role="group" aria-label={t("tilt.rotationPresets")}>
            <button type="button" aria-label={t("tilt.turnLeft")} data-testid="button-rotate-left" onClick={() => turn(90)}>
              <CONTROL_SYMBOLS.turnLeft size={16} aria-hidden="true" /> 90°</button>
            <button type="button" aria-label={t("tilt.turnRight")} data-testid="button-rotate-right" onClick={() => turn(-90)}>
              <CONTROL_SYMBOLS.turnRight size={16} aria-hidden="true" /> 90°</button>
          </div>
        </div>
        {(["x", "z"] as const).map(axis => {
          const angle = axis === "x" ? shownTiltX : shownTiltZ;
          const axisLabel = t(axis === "x" ? "tilt.x" : "tilt.z");
          return (
            <div className="tilt-axis-control" key={axis} data-axis={axis} data-shown={shownAxis === axis || undefined}>
              <label htmlFor={`${controlId}-slider-${axis}`}>{axisLabel}</label>
              <input
                id={`${controlId}-slider-${axis}`}
                type="range"
                min="-180"
                max="179"
                step="1"
                aria-label={t(axis === "x" ? "tilt.x" : "tilt.z")}
                aria-valuetext={t("tilt.degrees", { degrees: Math.round(angle) })}
                data-testid={`slider-tilt-${axis}`}
                value={Math.max(-180, Math.min(179, Math.round(angle)))}
                onChange={event => adjustTilt(axis, event.currentTarget.value)}
                {...sliderEvents(axis)}
              />
              <output htmlFor={`${controlId}-slider-${axis}`} data-testid={`value-tilt-${axis}`}>{Math.round(angle)}°</output>
              <div className="tilt-tilt-detents" role="group" aria-label={t("tilt.tiltPresets", { axis: axisLabel })}
                data-testid={`group-tilt-presets-${axis}`}>
                {TILT_DETENTS.map(detent => (
                  <button key={detent} type="button"
                    aria-label={t("tilt.setTilt", { axis: axisLabel, degrees: detent })}
                    aria-pressed={Math.round(angle) === detent}
                    data-testid={`button-tilt-detent-${axis}-${detent}`}
                    onClick={() => setTiltDetent(axis, detent)}>{detent}°</button>
                ))}
              </div>
            </div>
          );
        })}
      </DraggablePanel>
    </div>
  );
}
