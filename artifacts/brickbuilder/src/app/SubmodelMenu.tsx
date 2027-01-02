import { Star } from 'lucide-react';
import type { Editor } from './editor-types';
import type { PartSelection } from './use-part-selection';
import type { PremiumAccess } from './use-premium-access';
import type { SubmodelVisibility } from './use-submodel-visibility';
import SubmodelControls from '@/features/editor/SubmodelControls';
import {
  addPartsToGroup, createGroup, moveGroupTo, removePartsFromGroup, renameGroup, setGroupLocked, ungroup,
} from '@/features/editor/groups';
import { CONTROL_SYMBOLS } from '@/features/engine/control-symbols';
import { useI18n } from '@/i18n/I18nProvider';

interface SubmodelMenuProps {
  editor: Editor;
  premiumAccess: PremiumAccess;
  submodels: SubmodelVisibility;
  selection: PartSelection;
}

/** Submodel visibility and management, or the purchase dialog. */
export default function SubmodelMenu({ editor, premiumAccess, submodels, selection }: SubmodelMenuProps) {
  const { submodelAccess, requestPremium } = premiumAccess;
  const {
    submodelsOpen, setSubmodelsOpen, submodelGroups, hiddenSubmodelIds, setHiddenSubmodelIds,
    setIsolatedHiddenPartIds, hiddenPartIds, setSubmodelsHidden, isolateSubmodel,
  } = submodels;
  const { selectionIdSet, selectSubmodelParts } = selection;
  const { t } = useI18n();
  return (
    !submodelAccess ? <div className="fine-position submodel-controls">
      <button type="button" className="fine-position-toggle submodel-toggle"
        data-testid="button-submodels" data-premium-locked="true"
        aria-label={t("submodels.premiumRequired")} title={t("submodels.premiumRequired")}
        onClick={() => requestPremium("submodels")}>
        <CONTROL_SYMBOLS.submodels size={18} aria-hidden="true" />
        <span>{t("canvas.short.groups")}</span>
        <Star className="submodel-toggle-badge" size={12} aria-hidden="true" />
      </button>
    </div> :
    <SubmodelControls groups={submodelGroups} document={editor.document}
      hiddenGroupIds={hiddenSubmodelIds} hiddenPartIds={hiddenPartIds}
      open={submodelsOpen} onOpenChange={setSubmodelsOpen}
      selectionEnabled={editor.toolMode === 'select'} selectedPartIds={selectionIdSet} onSelectParts={selectSubmodelParts}
      onSetHidden={setSubmodelsHidden} onIsolate={isolateSubmodel}
      onShowAll={() => { setHiddenSubmodelIds(new Set()); setIsolatedHiddenPartIds(new Set()); }}
      management={{
        create: (name, partIds) => editor.updateDocument(current => createGroup(current, name, partIds)),
        rename: (id, name) => editor.updateDocument(current => renameGroup(current, id, name)),
        move: (id, parentId) => editor.updateDocument(current => moveGroupTo(current, id, parentId)),
        addParts: (id, partIds) => editor.updateDocument(current => addPartsToGroup(current, id, partIds)),
        removeParts: (id, partIds) => editor.updateDocument(current => removePartsFromGroup(current, id, partIds)),
        ungroup: id => editor.updateDocument(current => ungroup(current, id)),
        setLocked: (id, locked) => editor.updateDocument(current => setGroupLocked(current, id, locked)),
      }}
      portalToBody />
  );
}
