import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, Minus, Plus, X } from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";
import DraggablePanel from "@/features/editor/DraggablePanel";
import { measureFlexLength } from "./geometry";
import {
  applyFlexPathPreset,
  insertFlexAnchor,
  nudgeFlexAnchor,
  removeFlexAnchor,
  reverseFlexAnchors,
  setFlexProfile,
  setFlexSag,
  setFlexTargetLength,
  setFlexTension,
} from "./operations";
import { FLEX_MAX_ANCHORS, FLEX_PRESETS, FLEX_PROFILE_LIST, FLEX_QUICK_LENGTHS_STUDS } from "./presets";
import type { FlexPathPreset, FlexProfileId, FlexSpec } from "./types";
import "./flex-controls.css";

interface FlexControlsProps {
  open: boolean;
  darkMode?: boolean;
  onClose(): void;
  selectedFlexId: string | null;
  selectedFlex: FlexSpec | null;
  selectedAnchorIndex: number;
  onSelectAnchor(index: number): void;
  onCreateFlex(profile: FlexProfileId): void;
  onUpdateFlex(id: string, updater: (spec: FlexSpec) => FlexSpec): void;
  onBeginEdit(): void;
  onEndEdit(): void;
}

const ANCHOR_STEP_LDU = 10; // 0.5 studs

export default function FlexControls({
  open,
  darkMode = false,
  onClose,
  selectedFlexId,
  selectedFlex,
  selectedAnchorIndex,
  onSelectAnchor,
  onCreateFlex,
  onUpdateFlex,
  onBeginEdit,
  onEndEdit,
}: FlexControlsProps) {
  const { t, locale } = useI18n();
  const [newProfile, setNewProfile] = useState<FlexProfileId>("hose-smooth");
  const sliderRafRef = useRef<number | null>(null);
  const pendingSliderRef = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    if (sliderRafRef.current !== null) window.cancelAnimationFrame(sliderRafRef.current);
  }, []);

  const scheduleSliderUpdate = (run: () => void) => {
    pendingSliderRef.current = run;
    if (sliderRafRef.current !== null) return;
    sliderRafRef.current = window.requestAnimationFrame(() => {
      sliderRafRef.current = null;
      const next = pendingSliderRef.current;
      pendingSliderRef.current = null;
      next?.();
    });
  };

  useEffect(() => {
    if (!selectedFlex) return;
    if (selectedAnchorIndex >= selectedFlex.anchors.length) {
      onSelectAnchor(Math.max(0, selectedFlex.anchors.length - 1));
    }
  }, [selectedFlex, selectedAnchorIndex, onSelectAnchor]);

  const metrics = useMemo(
    () => (open && selectedFlex ? measureFlexLength(selectedFlex) : null),
    [open, selectedFlex],
  );

  if (!open) return null;
  const fixedLength = selectedFlex?.targetLengthLdu !== undefined;
  const displayStuds = metrics ? metrics.studs.toLocaleString(locale === "de" ? "de-DE" : "en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }) : "";
  const displayMm = metrics ? Math.round(metrics.mm) : 0;
  const safeAnchorIdx = selectedFlex
    ? Math.max(0, Math.min(selectedAnchorIndex, selectedFlex.anchors.length - 1))
    : 0;
  const activeAnchor = selectedFlex?.anchors[safeAnchorIdx];

  const cancelPendingSliderUpdate = () => {
    if (sliderRafRef.current !== null) {
      window.cancelAnimationFrame(sliderRafRef.current);
      sliderRafRef.current = null;
    }
    pendingSliderRef.current = null;
  };

  const applyDiscreteUpdate = (id: string, updater: (spec: FlexSpec) => FlexSpec) => {
    cancelPendingSliderUpdate();
    onEndEdit();
    onUpdateFlex(id, updater);
  };

  const handleInsertAnchor = () => {
    if (!selectedFlexId || !selectedFlex) return;
    let nextIdx = safeAnchorIdx;
    applyDiscreteUpdate(selectedFlexId, spec => {
      const segment = safeAnchorIdx < spec.anchors.length - 1 ? safeAnchorIdx : undefined;
      const res = insertFlexAnchor(spec, segment);
      nextIdx = res.insertedIndex;
      return res.spec;
    });
    onSelectAnchor(nextIdx);
  };

  const handleRemoveAnchor = () => {
    if (!selectedFlexId || !selectedFlex || selectedFlex.anchors.length <= 2) return;
    let nextIdx = safeAnchorIdx;
    applyDiscreteUpdate(selectedFlexId, spec => {
      const res = removeFlexAnchor(spec, safeAnchorIdx);
      nextIdx = res.nextSelected;
      return res.spec;
    });
    onSelectAnchor(nextIdx);
  };

  const handleNudge = (dx: number, dy: number, dz: number) => {
    if (!selectedFlexId) return;
    applyDiscreteUpdate(selectedFlexId, spec => nudgeFlexAnchor(spec, safeAnchorIdx, [dx, dy, dz]));
  };

  const handlePathPreset = (preset: FlexPathPreset) => {
    if (!selectedFlexId) return;
    applyDiscreteUpdate(selectedFlexId, spec => applyFlexPathPreset(spec, preset));
  };

  return (
    <DraggablePanel
      panelId="flex-controls"
      className={darkMode ? "fine-position-panel flex-panel is-dark" : "fine-position-panel flex-panel"}
      title={t("flex.panelTitle")}
      headingClassName="flex-panel-header"
      handleTestId="flex-panel-drag-handle"
      testId="flex-panel"
      portalToBody
      headingActions={
        <button
          type="button"
          className="flex-panel-close"
          onClick={onClose}
          aria-label={t("common.close")}
          data-testid="button-close-flex-panel"
        >
          <X size={16} aria-hidden="true" />
        </button>
      }
    >
      <div className="flex-panel-body">
        {selectedFlex && selectedFlexId ? (
          <>
            <section className="flex-section">
              <span className="flex-section-label">{t("flex.profileLabel")}</span>
              <div className="flex-chip-row">
                {FLEX_PROFILE_LIST.map(preset => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`flex-chip ${selectedFlex.profile === preset.id ? "active" : ""}`}
                    onClick={() => onUpdateFlex(selectedFlexId, spec => setFlexProfile(spec, preset.id))}
                    aria-pressed={selectedFlex.profile === preset.id}
                    data-testid={`flex-edit-profile-${preset.id}`}
                  >
                    {t(preset.labelKey)}
                  </button>
                ))}
              </div>
            </section>

            <section className="flex-section">
              <div className="flex-section-head">
                <span className="flex-section-label">{t("flex.anchorsLabel")}</span>
                <div className="flex-count-stepper">
                  <button
                    type="button"
                    className="flex-icon-action"
                    onClick={handleRemoveAnchor}
                    disabled={selectedFlex.anchors.length <= 2}
                    aria-label={t("flex.removeAnchor")}
                    title={t("flex.removeAnchor")}
                    data-testid="button-flex-remove-anchor"
                  >
                    <Minus size={14} aria-hidden="true" />
                  </button>
                  <span className="flex-count-value" data-testid="flex-anchor-count">
                    {selectedFlex.anchors.length}
                  </span>
                  <button
                    type="button"
                    className="flex-icon-action"
                    onClick={handleInsertAnchor}
                    disabled={selectedFlex.anchors.length >= FLEX_MAX_ANCHORS}
                    aria-label={t("flex.addAnchor")}
                    title={t("flex.addAnchor")}
                    data-testid="button-flex-add-anchor"
                  >
                    <Plus size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
              <p className="flex-hint">{t("flex.anchorsHint")}</p>
              <div className="flex-active-anchor-row">
                <span className="flex-section-label">{t("flex.activeAnchorLabel")}</span>
                <div className="flex-anchor-chips">
                  {selectedFlex.anchors.map((_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className={`flex-anchor-chip ${idx === safeAnchorIdx ? "active" : ""}`}
                      onClick={() => onSelectAnchor(idx)}
                      aria-pressed={idx === safeAnchorIdx}
                      data-testid={`flex-select-anchor-${idx}`}
                    >
                      #{idx + 1}
                    </button>
                  ))}
                </div>
              </div>
              {activeAnchor && (
                <div className="flex-nudge-grid" aria-label={t("flex.anchorNudgeLabel")}>
                  <div className="flex-nudge-axis">
                    <span>X</span>
                    <button type="button" onClick={() => handleNudge(-ANCHOR_STEP_LDU, 0, 0)} aria-label="X −">−</button>
                    <button type="button" onClick={() => handleNudge(ANCHOR_STEP_LDU, 0, 0)} aria-label="X +">+</button>
                  </div>
                  <div className="flex-nudge-axis">
                    <span>Y</span>
                    <button type="button" onClick={() => handleNudge(0, ANCHOR_STEP_LDU, 0)} aria-label="Y −">−</button>
                    <button type="button" onClick={() => handleNudge(0, -ANCHOR_STEP_LDU, 0)} aria-label="Y +">+</button>
                  </div>
                  <div className="flex-nudge-axis">
                    <span>Z</span>
                    <button type="button" onClick={() => handleNudge(0, 0, -ANCHOR_STEP_LDU)} aria-label="Z −">−</button>
                    <button type="button" onClick={() => handleNudge(0, 0, ANCHOR_STEP_LDU)} aria-label="Z +">+</button>
                  </div>
                </div>
              )}
            </section>

            <section className="flex-section">
              <div className="flex-section-head">
                <span className="flex-section-label">{t("flex.lengthLabel")}</span>
                <span className="flex-section-meta" data-testid="flex-length-readout">
                  {t("flex.lengthValue", { studs: displayStuds, mm: displayMm })}
                </span>
              </div>
              <div className="flex-chip-row">
                <button
                  type="button"
                  className={`flex-chip ${!fixedLength ? "active" : ""}`}
                  onClick={() => onUpdateFlex(selectedFlexId, spec => setFlexTargetLength(spec, undefined))}
                  aria-pressed={!fixedLength}
                  data-testid="button-flex-length-free"
                >
                  {t("flex.lengthFree")}
                </button>
                <button
                  type="button"
                  className={`flex-chip ${fixedLength ? "active" : ""}`}
                  onClick={() => onUpdateFlex(selectedFlexId, spec => setFlexTargetLength(spec, Math.round((metrics?.ldu ?? FLEX_PRESETS[spec.profile].defaultLengthLdu) / 20) * 20))}
                  aria-pressed={fixedLength}
                  data-testid="button-flex-length-fixed"
                >
                  {t("flex.lengthFixed")}
                </button>
              </div>
              {fixedLength && (
                <>
                  <input
                    type="range"
                    className="flex-slider"
                    min={2}
                    max={40}
                    step={0.5}
                    value={Math.round(((selectedFlex.targetLengthLdu ?? 160) / 20) * 2) / 2}
                    aria-label={t("flex.lengthLabel")}
                    data-testid="slider-flex-length"
                    onPointerDown={onBeginEdit}
                    onPointerUp={onEndEdit}
                    onPointerCancel={onEndEdit}
                    onBlur={onEndEdit}
                    onChange={event => {
                      const studs = Number(event.target.value);
                      if (Number.isFinite(studs)) {
                        scheduleSliderUpdate(() => onUpdateFlex(selectedFlexId, spec => setFlexTargetLength(spec, studs * 20)));
                      }
                    }}
                  />
                  <div className="flex-chip-row">
                    {FLEX_QUICK_LENGTHS_STUDS.map(studs => (
                      <button
                        key={studs}
                        type="button"
                        className={`flex-chip compact ${Math.abs((selectedFlex.targetLengthLdu ?? 0) - studs * 20) < 1 ? "active" : ""}`}
                        onClick={() => onUpdateFlex(selectedFlexId, spec => setFlexTargetLength(spec, studs * 20))}
                        data-testid={`flex-quick-length-${studs}`}
                      >
                        {studs}L
                      </button>
                    ))}
                  </div>
                </>
              )}
            </section>

            <section className="flex-section">
              <span className="flex-section-label">{t("flex.pathLabel")}</span>
              <label className="flex-slider-row">
                <span>{t("flex.tensionLabel")}</span>
                <input
                  type="range"
                  className="flex-slider"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(selectedFlex.tension * 100)}
                  aria-label={t("flex.tensionLabel")}
                  data-testid="slider-flex-tension"
                  onPointerDown={onBeginEdit}
                  onPointerUp={onEndEdit}
                  onPointerCancel={onEndEdit}
                  onBlur={onEndEdit}
                  onChange={event => {
                    const value = Number(event.target.value) / 100;
                    scheduleSliderUpdate(() => onUpdateFlex(selectedFlexId, spec => setFlexTension(spec, value)));
                  }}
                />
                <span className="flex-slider-value">{Math.round(selectedFlex.tension * 100)}%</span>
              </label>
              <label className="flex-slider-row">
                <span>{t("flex.sagLabel")}</span>
                <input
                  type="range"
                  className="flex-slider"
                  min={-6}
                  max={10}
                  step={0.5}
                  value={Math.round(((selectedFlex.sagLdu ?? 0) / 20) * 2) / 2}
                  aria-label={t("flex.sagLabel")}
                  data-testid="slider-flex-sag"
                  onPointerDown={onBeginEdit}
                  onPointerUp={onEndEdit}
                  onPointerCancel={onEndEdit}
                  onBlur={onEndEdit}
                  onChange={event => {
                    const studs = Number(event.target.value);
                    scheduleSliderUpdate(() => onUpdateFlex(selectedFlexId, spec => setFlexSag(spec, studs * 20)));
                  }}
                />
                <span className="flex-slider-value">{((selectedFlex.sagLdu ?? 0) / 20).toFixed(1)}</span>
              </label>
              <div className="flex-chip-row">
                <button type="button" className="flex-chip compact" onClick={() => handlePathPreset("straight")} data-testid="flex-preset-straight">{t("flex.presetStraight")}</button>
                <button type="button" className="flex-chip compact" onClick={() => handlePathPreset("arch")} data-testid="flex-preset-arch">{t("flex.presetArch")}</button>
                <button type="button" className="flex-chip compact" onClick={() => handlePathPreset("s-curve")} data-testid="flex-preset-scurve">{t("flex.presetSCurve")}</button>
                <button
                  type="button"
                  className="flex-chip compact"
                  onClick={() => onUpdateFlex(selectedFlexId, reverseFlexAnchors)}
                  aria-label={t("flex.reversePath")}
                  title={t("flex.reversePath")}
                  data-testid="flex-preset-reverse"
                >
                  <ArrowLeftRight size={13} aria-hidden="true" />
                </button>
              </div>
            </section>
          </>
        ) : (
          <>
            <section className="flex-section" data-testid="flex-create-section">
              <span className="flex-section-label">{t("flex.createSection")}</span>
              <div className="flex-chip-row" role="radiogroup" aria-label={t("flex.profileLabel")}>
                {FLEX_PROFILE_LIST.map(preset => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`flex-chip ${newProfile === preset.id ? "active" : ""}`}
                    onClick={() => setNewProfile(preset.id)}
                    aria-pressed={newProfile === preset.id}
                    data-testid={`flex-create-profile-${preset.id}`}
                  >
                    {t(preset.labelKey)}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="flex-primary-action"
                onClick={() => onCreateFlex(newProfile)}
                data-testid="button-create-flex-part"
              >
                <Plus size={15} aria-hidden="true" />
                <span>{t("flex.addPart")}</span>
              </button>
            </section>
            <p className="flex-empty-hint" data-testid="flex-empty-hint">{t("flex.selectHint")}</p>
          </>
        )}
      </div>
    </DraggablePanel>
  );
}
