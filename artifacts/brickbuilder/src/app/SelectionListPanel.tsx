import { useCallback, useMemo, useRef } from 'react';
import type { Editor } from './editor-types';
import type { PartSelection } from './use-part-selection';
import type { SubmodelVisibility } from './use-submodel-visibility';
import DraggablePanel from '@/features/editor/DraggablePanel';
import type { GroupSelectionTarget } from '@/features/editor/GroupSelectionItem';
import GroupSelectionRows from '@/features/editor/GroupSelectionRows';
import { matchesPartSearchText } from '@/features/parts/search-normalize';
import { useI18n } from '@/i18n/I18nProvider';

interface SelectionListPanelProps {
  editor: Editor;
  submodels: SubmodelVisibility;
  selection: PartSelection;
}

const NO_TARGETS: GroupSelectionTarget[] = [];

/** List of all parts for selecting several of them. */
export default function SelectionListPanel({ editor, submodels, selection }: SelectionListPanelProps) {
  const { hiddenPartIds } = submodels;
  const {
    groupSelectionOpen, setGroupSelectionOpen, rotationTargetQuery, setRotationTargetQuery, availableRotationTargets,
    rotationTargetIds, selectionIdSet, invertSelection, selectConnectedAssembly, selectMatchingParts,
    clearSelection, toggleSelectionTarget,
  } = selection;
  const { t } = useI18n();
  const toggleTarget = useRef(toggleSelectionTarget);
  toggleTarget.current = toggleSelectionTarget;
  const handleItemChange = useCallback((checked: boolean, id: string) => toggleTarget.current(id, checked), []);
  const listedTargets = useMemo(() => groupSelectionOpen
    ? availableRotationTargets.filter(target => !hiddenPartIds.has(target.id) &&
      matchesPartSearchText(rotationTargetQuery, target.searchText)) : NO_TARGETS,
  [groupSelectionOpen, availableRotationTargets, hiddenPartIds, rotationTargetQuery]);
  return (
    <div className="rotation-selection selection-panel-host rotation-selection-mobile"
      data-open={groupSelectionOpen} data-testid="group-selection-menu">
      <DraggablePanel className="rotation-selection-panel"
        panelId="rotation-selection-panel-mobile"
        title={t("group.title")} headingClassName="rotation-selection-heading"
        handleTestId="button-move-group-panel-mobile"
        portalOnMobile onClose={() => setGroupSelectionOpen(false)} closeTestId="button-close-group-panel"
        hidden={!groupSelectionOpen}>
        <label className="rotation-selection-search">
          <span className="sr-only">{t("group.search")}</span>
          <input aria-label={t("group.search")} value={rotationTargetQuery}
            onChange={event => setRotationTargetQuery(event.target.value)} placeholder={t("editor.idOrName")} />
        </label>
        <div className="rotation-selection-summary">
          <p>{rotationTargetIds.length > 1
            ? t("group.selectedSummary", { count: rotationTargetIds.length })
            : t(rotationTargetIds.length ? "group.selectedSummary.one" : "group.selectedSummary.none")}</p>
          <button type="button" onClick={clearSelection} disabled={!rotationTargetIds.length}
            data-testid="button-selection-clear">{t("selection.clear")}</button>
        </div>
        <div className="rotation-selection-quick-actions" role="group" aria-label={t("selection.actions")}
          data-testid="selection-quick-actions">
          <button type="button" onClick={invertSelection} disabled={!availableRotationTargets.some(target => !hiddenPartIds.has(target.id))}
            data-testid="button-selection-invert">{t("selection.invert")}</button>
          <button type="button" onClick={selectConnectedAssembly} disabled={!rotationTargetIds.length}
            data-testid="button-selection-connected">{t("selection.connected")}</button>
          <button type="button" onClick={() => selectMatchingParts(false)} disabled={!editor.selectedId}
            data-testid="button-selection-same-part">{t("selection.samePart")}</button>
          <button type="button" onClick={() => selectMatchingParts(true)} disabled={!editor.selectedId}
            data-testid="button-selection-same-part-color">{t("selection.samePartColor")}</button>
        </div>
        <GroupSelectionRows targets={listedTargets} document={editor.document}
          selectedIds={selectionIdSet} onChange={handleItemChange} />
      </DraggablePanel>
    </div>
  );
}
