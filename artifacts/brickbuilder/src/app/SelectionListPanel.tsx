import { useCallback, useRef } from 'react';
import type { Editor } from './editor-types';
import type { PartSelection } from './use-part-selection';
import type { SubmodelVisibility } from './use-submodel-visibility';
import DraggablePanel from '@/features/editor/DraggablePanel';
import GroupSelectionItem from '@/features/editor/GroupSelectionItem';
import { matchesPartSearchText } from '@/features/parts/search-normalize';
import { useI18n } from '@/i18n/I18nProvider';

interface SelectionListPanelProps {
  editor: Editor;
  submodels: SubmodelVisibility;
  selection: PartSelection;
}

/** List of all parts for selecting several of them. */
export default function SelectionListPanel({ editor, submodels, selection }: SelectionListPanelProps) {
  const { hiddenPartIds } = submodels;
  const {
    groupSelectionOpen, rotationTargetQuery, setRotationTargetQuery, availableRotationTargets,
    rotationTargetIds, selectionIdSet, invertSelection, selectConnectedAssembly, selectMatchingParts,
    clearSelection, toggleSelectionTarget,
  } = selection;
  const { t } = useI18n();
  const toggleTarget = useRef(toggleSelectionTarget);
  toggleTarget.current = toggleSelectionTarget;
  const handleItemChange = useCallback((checked: boolean, id: string) => toggleTarget.current(id, checked), []);
  return (
    <div className="rotation-selection selection-panel-host rotation-selection-mobile"
      data-open={groupSelectionOpen} data-testid="group-selection-menu">
      <DraggablePanel className="rotation-selection-panel"
        panelId="rotation-selection-panel-mobile"
        title={t("group.title")} headingClassName="rotation-selection-heading"
        handleTestId="button-move-group-panel-mobile"
        portalOnMobile
        hidden={!groupSelectionOpen}>
        <label className="rotation-selection-search">
          <span className="sr-only">{t("group.search")}</span>
          <input aria-label={t("group.search")} value={rotationTargetQuery}
            onChange={event => setRotationTargetQuery(event.target.value)} placeholder={t("editor.idOrName")} />
        </label>
        <p>{t("group.selectedSummary", { count: rotationTargetIds.length })}</p>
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
          <button type="button" onClick={clearSelection} disabled={!rotationTargetIds.length}
            data-testid="button-selection-clear">{t("selection.clear")}</button>
        </div>
        <div className="rotation-selection-list">
          {/* One row for every part of the model: too many to keep up to date while closed. */}
          {groupSelectionOpen && availableRotationTargets.filter(target => !hiddenPartIds.has(target.id) &&
            matchesPartSearchText(rotationTargetQuery, target.searchText)).map(target => (
            <GroupSelectionItem key={target.id} target={target} document={editor.document}
              checked={selectionIdSet.has(target.id)}
              onChange={handleItemChange} />
          ))}
        </div>
      </DraggablePanel>
    </div>
  );
}
