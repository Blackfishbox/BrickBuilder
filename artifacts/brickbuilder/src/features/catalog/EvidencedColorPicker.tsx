import { errorText } from "@/i18n/error-text";
import { Fragment, useEffect, useId, useMemo, useState, type CSSProperties } from "react";
import { Check, Pipette, Search, SlidersHorizontal } from "lucide-react";
import { ensureCatalog, ensureColorEvidence, useCatalog, useColorEvidence } from "./client";
import {
  COLOR_FAMILIES, displayColorName, evidencePalette, filterColorPalette, groupColorsByUse,
  selectionColorEvidence, type ColorFamily, type ColorSort, type EvidenceSwatch,
} from "./color-evidence";
import { confirmedBrickLinkColorNames } from "./data";
import manifest from "./color-evidence-manifest.json";
import { useI18n } from "@/i18n/I18nProvider";

interface Props {
  palette: EvidenceSwatch[];
  current: EvidenceSwatch[];
  /** LDraw codes of the colors in the model; they are listed first. */
  modelCodes?: readonly string[];
  references: string[];
  locked: boolean;
  mobile?: boolean;
  highlightFirstColor?: boolean;
  colorToolMode?: "sample" | "paint" | null;
  onStartColorSampling?: () => void;
  onChange(color: EvidenceSwatch, bypassEvidence: boolean): void;
}
export default function EvidencedColorPicker({
  palette, current, modelCodes = [], references, locked, mobile, highlightFirstColor = false,
  colorToolMode = null, onStartColorSampling, onChange,
}: Props) {
  const { locale, t } = useI18n();
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<ColorFamily>("all");
  const [sort, setSort] = useState<ColorSort>("common");
  const [filterOpen, setFilterOpen] = useState(false);
  const filterId = useId();
  const [showAllColors, setShowAllColors] = useState(false);
  const evidence = useColorEvidence();
  const catalog = useCatalog();
  useEffect(() => { void ensureColorEvidence().catch(() => undefined); }, []);
  useEffect(() => { void ensureCatalog().catch(() => undefined); }, []);
  const referenceScope = JSON.stringify([...new Set(references)].sort());
  useEffect(() => { setShowAllColors(false); }, [referenceScope]);
  const result = selectionColorEvidence(references, evidence.index);
  const { visible, preserved } = evidencePalette(palette, showAllColors ? undefined : result.codes, current);
  const aliasesByCode = useMemo(() => Object.fromEntries(
    Object.keys(catalog.index?.colors ?? {}).map(code =>
      [code, confirmedBrickLinkColorNames(catalog.index, code)]),
  ), [catalog.index]);
  const filteredVisible = filterColorPalette(visible, query, family, sort, aliasesByCode);
  const groups = sort === "common" ? groupColorsByUse(filteredVisible, modelCodes)
    : [{ name: null, colors: filteredVisible }];
  const selected = (code: string) => current.some(c => c.ldrawCode === code);
  const firstAlternativeCode = groups.flatMap(group => group.colors).find(color => !selected(color.ldrawCode))?.ldrawCode;
  const familyLabel = (value: ColorFamily) => t(`color.family.${value}`);
  const sortChoice = <label className="color-picker-sort">
    <span className={mobile ? "sr-only" : undefined}>{t("color.sortLabel")}</span>
    <select value={sort} onChange={event => setSort(event.target.value as ColorSort)} data-testid="color-sort">
      <option value="common">{t("color.sort.common")}</option>
      <option value="name-asc">{t("color.sort.nameAsc")}</option>
      <option value="name-desc">{t("color.sort.nameDesc")}</option>
      <option value="code-asc">{t("color.sort.codeAsc")}</option>
    </select>
  </label>;
  const familyChoice = <div className={`color-family-filters ${mobile ? "mobile" : ""}`} role="group" aria-label={t("color.filterLabel")}>
    {COLOR_FAMILIES.map(value => <button key={value} type="button"
      className={family === value ? "active" : ""}
      aria-pressed={family === value} onClick={() => setFamily(value)}
      data-testid={`color-family-${value}`}>{familyLabel(value)}</button>)}
  </div>;
  return <>
    {/* Without a part there is nothing to say about its colors. */}
    {(locked || references.length > 0 || evidence.status !== "ready") && <p className="color-evidence-status" role="status" data-testid="color-evidence-status">
      {locked ? t("color.locked") : result.known
        ? t(result.known > 1 ? "color.observedMany" : "color.observed")
        : references.length > 0 && t("color.unknown")}
      {!locked && result.known > 0 && result.codes?.length === 0 && t("color.noMatches")}
      {result.unknown > 0 && result.known > 0 && ` ${t(result.unknown === 1 ? "color.unknownParts" : "color.unknownPartsMany", { count: result.unknown })}`}
      {evidence.status === "loading" && t("color.loadingEvidence")}
      {evidence.status === "error" && <> {errorText(evidence.error, locale)} <button type="button" onClick={() => void ensureColorEvidence().catch(() => undefined)}>{t("color.retryEvidence")}</button></>}
    </p>}
    <div className="color-picker-actions">
    {!locked && result.known > 0 && <div className="color-availability-override">
      <button type="button" aria-label={t("color.overrideLabel")} aria-pressed={showAllColors}
        data-testid="color-show-all-toggle" onClick={() => setShowAllColors(value => !value)}>
        {t(showAllColors ? "color.showProvenOnly" : "color.showAll")}
      </button>
      {showAllColors && <span role="status" data-testid="color-override-notice">{t("color.overrideNotice")}</span>}
    </div>}
    {onStartColorSampling && <div className="color-tool-picker">
      <button type="button" aria-pressed={colorToolMode !== null}
        aria-label={t(colorToolMode === "paint" ? "color.toolResample" : "color.toolStart")}
        title={t(colorToolMode === "paint" ? "color.toolResample" : "color.toolStart")}
        data-testid="button-color-pipette" onClick={onStartColorSampling}>
        <Pipette size={15} aria-hidden="true" />
        {t(colorToolMode === "paint" ? "color.toolResample" : mobile ? "color.toolShort" : "color.toolShortest")}
      </button>
      {colorToolMode && <span role="status">
        {t(colorToolMode === "sample" ? "color.toolPickPrompt" : "color.toolPaintPrompt")}
      </span>}
    </div>}
    </div>
    <div className={`color-picker-controls ${mobile ? "mobile" : ""}`}>
      <label className="color-picker-search">
        <Search size={16} aria-hidden="true" />
        <span className="sr-only">{t("color.searchLabel")}</span>
        <input type="search" value={query} onChange={event => setQuery(event.target.value)}
          placeholder={t("color.searchPlaceholder")} data-testid="color-search" />
      </label>
      {mobile ? sortChoice : <button type="button" className={`color-filter-toggle${family !== "all" || sort !== "common" ? " is-active" : ""}`}
        aria-expanded={filterOpen} aria-controls={filterId} title={t("color.filterOpen")}
        aria-label={family === "all" ? t("color.filterOpen") : `${t("color.filterOpen")}: ${familyLabel(family)}`}
        data-testid="button-color-filter" onClick={() => setFilterOpen(value => !value)}>
        <SlidersHorizontal size={15} aria-hidden="true" />
        <span>{family === "all" ? t("color.filter") : familyLabel(family)}</span>
      </button>}
    </div>
    {mobile ? familyChoice : <div id={filterId} className="color-filter-options" hidden={!filterOpen}>{sortChoice}{familyChoice}</div>}
    <div className={mobile ? "mobile-color-grid" : "color-grid"} role="group" aria-label={t("color.swatches")}
      style={mobile ? { maxHeight: "45vh", overflowY: "auto" } : undefined}>
      {groups.map(group => <Fragment key={group.name ?? "all"}>
      {group.name && groups.length > 1 && <p className="color-group-title" data-testid={`color-group-${group.name}`}>
        {t(`color.group.${group.name}`)}</p>}
      {group.colors.map(color => <button key={color.ldrawCode} type="button"
        className={`${mobile ? "mobile-color-option" : "swatch"} ${selected(color.ldrawCode) ? "selected" : ""}`}
        style={mobile ? undefined : { "--swatch-color": color.value } as CSSProperties}
        aria-label={t("color.selectName", { name: displayColorName(color.name) })} aria-pressed={selected(color.ldrawCode)}
        disabled={locked} onClick={() => onChange(color, showAllColors)}
        data-tour-target={highlightFirstColor && color.ldrawCode === firstAlternativeCode ? "true" : undefined}
        data-testid={`${mobile ? "mobile" : "button"}-color-${color.name.toLowerCase()}`}>
        {mobile
          ? <><span style={{ "--swatch-color": color.value } as CSSProperties} /><span>{displayColorName(color.name)}</span></>
          : <span className="swatch-label">{displayColorName(color.name)}</span>}
        {selected(color.ldrawCode) && <Check size={mobile ? 16 : 13} />}
      </button>)}
      </Fragment>)}
      {!filteredVisible.length && <p className="color-picker-empty">{t("color.noFilterMatches")}</p>}
    </div>
    {preserved.length > 0 && <div className="color-evidence-status" data-testid="preserved-colors">
      <strong>{t("color.currentPreserved")}</strong>
      {preserved.map(color => <div key={color.ldrawCode}>
        <span className="preserved-color-dot" style={{ background: color.value }} />
         {displayColorName(color.name)} · LDraw {color.ldrawCode} · {result.codes === undefined ? t("color.notInPalette") : t("color.notProven")}
      </div>)}
    </div>}
    <details className="color-evidence-status"><summary>{t("color.evidenceTitle")}</summary>
      <p>{t("color.additionalHelp")}</p>
      {!locked && result.ambiguous > 0 && <p>{t(result.ambiguous === 1 ? "color.ambiguousParts" : "color.ambiguousPartsMany", { count: result.ambiguous })}</p>}
      {!locked && result.unmappedColors > 0 && <p>{t(result.unmappedColors === 1 ? "color.unmapped" : "color.unmappedMany", { count: result.unmappedColors })}</p>}
      <p>{t("color.evidenceDescription", { date: manifest.snapshotDate })}</p>
      <p>{t("color.attributionPrefix")} <a href="https://rebrickable.com/downloads/" target="_blank" rel="noreferrer">Rebrickable</a> {t("color.attributionSuffix")} {t("color.license")}</p>
      <p><a href="https://rebrickable.com/downloads/" target="_blank" rel="noreferrer">{t("color.source")}</a>
        {" · "}<a href={manifest.termsUrl} target="_blank" rel="noreferrer">{t("color.terms")}</a></p>
    </details>
  </>;
}
