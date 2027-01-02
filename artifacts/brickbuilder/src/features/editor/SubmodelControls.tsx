import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Eye, EyeOff, Focus, Lock, LockOpen, Pencil, RotateCcw } from "lucide-react";
import DraggablePanel from "./DraggablePanel";
import type { BuilderDocument } from "./model";
import type { SubmodelOccurrence } from "./submodels";
import GroupEditor, { GroupCreator, type GroupManagement } from "./GroupEditor";
import type { GroupView } from "./groups";
import { reuseGeometryCache } from "@/features/engine/ldraw-geometry";
import { CONTROL_SYMBOLS } from "@/features/engine/control-symbols";
import { useI18n } from "@/i18n/I18nProvider";
import "./fine-position.css";
import "./submodel-controls.css";

const isolatedDocuments = new WeakMap<BuilderDocument, Map<string, BuilderDocument>>();

/** Documents containing exactly one group's parts, cached so the queue can reuse its result. */
export function submodelPreviewDocument(document: BuilderDocument, group: SubmodelOccurrence): BuilderDocument | null {
  if (!group.partIds.length) return null;
  let cache = isolatedDocuments.get(document);
  if (!cache) { cache = new Map(); isolatedDocuments.set(document, cache); }
  const cached = cache.get(group.id);
  if (cached) return cached;
  const ids = new Set(group.partIds);
  const bricks = document.bricks.filter(brick => ids.has(brick.id));
  const instances = document.imported?.instances.filter(part => ids.has(part.id)) ?? [];
  if (!bricks.length && !instances.length) return null;
  const imported = document.imported && { ...document.imported, instances };
  if (document.imported && imported) reuseGeometryCache(document.imported, imported);
  const isolated: BuilderDocument = { ...document, instructions: undefined, bricks, imported };
  cache.set(group.id, isolated);
  return isolated;
}

type PreviewState = { status: "idle" | "loading" | "error" } | { status: "ready"; src: string };

function SubmodelPreview({ document, group }: { document: BuilderDocument; group: SubmodelOccurrence }) {
  const { t } = useI18n();
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<PreviewState>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: "80px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    const isolated = submodelPreviewDocument(document, group);
    if (!isolated) { setState({ status: "idle" }); return; }
    const controller = new AbortController();
    setState({ status: "loading" });
    // Empty occurrence: the isolated document already holds only this group's parts.
    import("@/features/instructions/callouts")
      .then(({ instructionCalloutImage }) => {
        controller.signal.throwIfAborted();
        return instructionCalloutImage(isolated, { id: `submodel:${group.id}`, title: group.name || "Submodel",
          occurrence: [], partIds: group.partIds },
          controller.signal, { transparentBackground: true });
      })
      .then(src => { if (!controller.signal.aborted) setState({ status: "ready", src }); })
      .catch(() => { if (!controller.signal.aborted) setState({ status: "error" }); });
    return () => controller.abort();
  }, [visible, document, group, attempt]);
  return <span ref={ref} className="submodel-preview" data-status={state.status}
    data-testid={`img-submodel-preview-${group.id}`}>
    {state.status === "ready" && <img src={state.src} alt="" />}
    {state.status === "idle" && !group.partIds.length && <CONTROL_SYMBOLS.submodels size={20} aria-hidden="true" />}
    {(state.status === "loading" || (state.status === "idle" && group.partIds.length > 0)) &&
      <span className="submodel-preview-note" role="status">{t("submodels.previewLoading")}</span>}
    {state.status === "error" && <button type="button" className="submodel-preview-note"
      onClick={() => setAttempt(value => value + 1)} title={t("submodels.previewRetry")}
      data-testid={`button-submodel-preview-retry-${group.id}`}>{t("submodels.previewFailed")}</button>}
  </span>;
}

export default function SubmodelControls({
  groups, document, hiddenGroupIds, hiddenPartIds, open, onOpenChange, onSetHidden, onShowAll, onIsolate,
  management, selectionEnabled = false, selectedPartIds = new Set<string>(), onSelectParts, portalOnMobile = false, portalToBody = false,
}: {
  groups: readonly (SubmodelOccurrence & Partial<GroupView>)[];
  document: BuilderDocument;
  management?: GroupManagement;
  hiddenGroupIds: ReadonlySet<string>;
  hiddenPartIds?: ReadonlySet<string>;
  open: boolean;
  onOpenChange(open: boolean): void;
  onSetHidden(groupIds: readonly string[], hidden: boolean): void;
  onShowAll(): void;
  onIsolate?(groupId: string): void;
  selectionEnabled?: boolean;
  selectedPartIds?: ReadonlySet<string>;
  onSelectParts?(partIds: readonly string[], selected: boolean): void;
  portalOnMobile?: boolean;
  portalToBody?: boolean;
}) {
  const { t } = useI18n();
  const [editingId, setEditingId] = useState<string | null>(null);
  /** The group whose further actions are shown. */
  const [activeId, setActiveId] = useState<string | null>(null);
  const toggleActions = (id: string) => setActiveId(current => current === id ? null : id);
  const panelId = `submodel-panel-${useId().replace(/:/g, "")}`;
  const context = useMemo(() => {
    const totals = new Map<string, number>(), seen = new Map<string, number>();
    groups.forEach(group => totals.set(group.section, (totals.get(group.section) ?? 0) + 1));
    const byId = new Map(groups.map(group => [group.id, group]));
    return new Map(groups.map(group => {
      const index = (seen.get(group.section) ?? 0) + 1;
      seen.set(group.section, index);
      const parent = group.parentId ? byId.get(group.parentId) : undefined;
      return [group.id, { index, total: totals.get(group.section) ?? 1, parent: parent?.name }];
    }));
  }, [groups]);
  const checkedIds = selectionEnabled ? groups.filter(group =>
    group.partIds.length > 0 && group.partIds.every(id => selectedPartIds.has(id))).map(group => group.id) : [];
  const checked = new Set(checkedIds);
  const groupHiddenParts = useMemo(() => {
    const ids = new Set<string>();
    groups.forEach(group => {
      if (hiddenGroupIds.has(group.id)) group.partIds.forEach(id => ids.add(id));
    });
    return ids;
  }, [groups, hiddenGroupIds]);
  const hiddenParts = hiddenPartIds ?? groupHiddenParts;
  const hiddenCount = groups.filter(group => group.partIds.length > 0 && group.partIds.every(id => hiddenParts.has(id))).length;
  return <div className="fine-position submodel-controls" data-open={open} data-testid="submodel-menu">
    <button type="button" className={`fine-position-toggle submodel-toggle${open ? " is-open" : ""}`}
      aria-expanded={open} aria-controls={panelId} aria-label={t("submodels.open")} title={t("submodels.title")}
      data-hidden-count={hiddenCount || undefined}
      data-testid="button-submodels" onClick={() => onOpenChange(!open)}>
      <CONTROL_SYMBOLS.submodels size={18} aria-hidden="true" />
      <span>{t("canvas.short.groups")}</span>
      {hiddenCount > 0 && <span className="submodel-toggle-badge" data-testid="text-submodels-hidden-count">{hiddenCount}</span>}
    </button>
    <DraggablePanel className="fine-position-panel submodel-panel" panelId={panelId} title={t("submodels.title")}
      headingClassName="fine-position-heading submodel-heading" handleTestId="button-move-submodel-panel"
      portalOnMobile={portalOnMobile} portalToBody={portalToBody} hidden={!open}
      onClose={() => onOpenChange(false)} closeLabel={t("submodels.close")} closeTestId="button-close-submodels">
      <div className="submodel-body">
        <div className="submodel-fixed-header" data-testid="submodel-fixed-header">
          <small data-idle={!hiddenCount && !groups.some(group => group.protected) || undefined}>{t("submodels.summary", { hidden: hiddenCount, total: groups.length })}
            {hiddenCount > 0 && ` ${t("submodels.hiddenHint")}`}
            {groups.some(group => group.protected) && ` ${t("submodels.lockedGroupsHint")}`}</small>
          <div className="submodel-bulk" data-selection-enabled={selectionEnabled}>
            {selectionEnabled && <><button type="button" disabled={!checkedIds.length} data-testid="button-submodels-hide-selected"
              onClick={() => onSetHidden(checkedIds, true)}>
              <EyeOff size={15} aria-hidden="true" />{t("submodels.hideSelected", { count: checkedIds.length })}
            </button>
            <button type="button" disabled={!checkedIds.length} data-testid="button-submodels-show-selected"
              onClick={() => onSetHidden(checkedIds, false)}>
              <Eye size={15} aria-hidden="true" />{t("submodels.showSelected", { count: checkedIds.length })}
            </button></>}
            <button type="button" disabled={!hiddenParts.size} data-testid="button-submodels-show-all" onClick={onShowAll}>
              <RotateCcw size={15} aria-hidden="true" />{t("submodels.showAll")}
            </button>
          </div>
        </div>
        <div className="submodel-list-scroll" data-testid="submodel-scroll-body">
          {open && management && <GroupCreator groups={groups as readonly GroupView[]}
            selectedPartIds={selectedPartIds} management={management} />}
          {open && <ul className="submodel-list" data-testid="list-submodels">
            {groups.map(group => {
              const explicitlyHidden = hiddenGroupIds.has(group.id);
              const hidden = explicitlyHidden || (group.partIds.length > 0 && group.partIds.every(id => hiddenParts.has(id)));
              const info = context.get(group.id)!;
              const label = group.name || group.section;
              // A single group needs no tap to choose it.
              const expanded = groups.length === 1 || activeId === group.id;
              return <li key={group.id} className="submodel-row" data-hidden={hidden || undefined} data-expanded={expanded || undefined}
                style={{ paddingLeft: 6 + Math.min(group.depth, 6) * 10 }} data-testid={`row-submodel-${group.id}`}
                onClick={event => {
                  const element = event.target as Element;
                  if (!element.closest("button, label, form, .group-editor, .submodel-row-actions")) toggleActions(group.id);
                }}>
                {selectionEnabled && <label className="submodel-check">
                  <input type="checkbox" checked={checked.has(group.id)}
                    ref={element => { if (element) element.indeterminate = !checked.has(group.id) && group.partIds.some(id => selectedPartIds.has(id)); }}
                    onChange={event => onSelectParts?.(group.partIds, event.target.checked)}
                    aria-label={t("submodels.choose", { name: label })} data-testid={`checkbox-submodel-${group.id}`} />
                </label>}
                <SubmodelPreview document={document} group={group} />
                <button type="button" className="submodel-text" aria-expanded={expanded} title={label}
                  aria-label={t("submodels.actions", { name: label })} onClick={() => toggleActions(group.id)}
                  data-testid={`button-submodel-actions-${group.id}`}>
                  <strong title={label}>{label}</strong>
                  <span>
                    {t(group.partIds.length === 1 ? "submodels.parts.one" : "submodels.parts", { count: group.partIds.length })}
                    {info.total > 1 && ` · ${t("submodels.occurrence", { index: info.index, total: info.total })}`}
                    {info.parent ? ` · ${t("submodels.inside", { name: info.parent })}` : ""}
                    {hidden && <> · <em>{t("submodels.stateHidden")}</em></>}
                  </span>
                </button>
                  <button type="button" className="submodel-eye" aria-pressed={hidden}
                    aria-label={t(hidden ? "submodels.show" : "submodels.hide", { name: label })}
                    title={t(hidden ? "submodels.show" : "submodels.hide", { name: label })}
                    disabled={!explicitlyHidden && group.partIds.length > 0 && group.partIds.every(id => groupHiddenParts.has(id))}
                    onClick={() => onSetHidden([group.id], !hidden)} data-testid={`button-submodel-visibility-${group.id}`}>
                    {hidden ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                    <span>{t(hidden ? "submodels.short.show" : "submodels.short.hide")}</span>
                  </button>
                {expanded && <span className="submodel-row-actions">
                  <button type="button" className="submodel-eye" title={t("submodels.isolate", { name: label })}
                    aria-label={t("submodels.isolate", { name: label })} onClick={() => onIsolate?.(group.id)}
                    data-testid={`button-submodel-isolate-${group.id}`}>
                    <Focus size={17} aria-hidden="true" />
                    <span>{t("submodels.short.isolate")}</span>
                  </button>
                  {management && <><button type="button" className="submodel-eye" aria-pressed={!!group.locked}
                    title={t(group.locked ? "submodels.unlock" : "submodels.lock", { name: label })}
                    aria-label={t(group.locked ? "submodels.unlock" : "submodels.lock", { name: label })}
                    onClick={() => management.setLocked(group.id, !group.locked)}
                    data-testid={`button-group-lock-${group.id}`}>
                    {group.protected ? <Lock size={17} aria-hidden="true" /> : <LockOpen size={17} aria-hidden="true" />}
                    <span>{t(group.locked ? "submodels.short.unlock" : "submodels.short.lock")}</span>
                  </button>
                  <button type="button" className="submodel-eye" aria-expanded={editingId === group.id}
                    title={t("submodels.edit", { name: label })} aria-label={t("submodels.edit", { name: label })}
                    onClick={() => setEditingId(current => current === group.id ? null : group.id)}
                    data-testid={`button-group-edit-${group.id}`}>
                    <Pencil size={17} aria-hidden="true" />
                    <span>{t("submodels.short.edit")}</span>
                  </button></>}
                </span>}
                {management && expanded && editingId === group.id && <GroupEditor key={`${group.id}:${label}`} group={group as GroupView}
                  groups={groups as readonly GroupView[]} selectedPartIds={selectedPartIds} management={management} />}
              </li>;
            })}
          </ul>}
        </div>
      </div>
    </DraggablePanel>
  </div>;
}
