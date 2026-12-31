import { useEffect, useMemo, useState } from 'react';
import type { Editor } from './editor-types';
import type { PremiumAccess } from './use-premium-access';
import { groupViews } from '@/features/editor/groups';
import { submodelHiddenPartIds } from '@/features/editor/submodels';

interface UseSubmodelVisibilityOptions {
  editor: Editor;
  premiumAccess: PremiumAccess;
  instructionsOpen: boolean;
}

/** Which submodels are shown. View-local: never persisted, reset when the project changes. */
export function useSubmodelVisibility({ editor, premiumAccess, instructionsOpen }: UseSubmodelVisibilityOptions) {
  const { submodelAccess } = premiumAccess;
  const [submodelsOpen, setSubmodelsOpen] = useState(false);
  const [hiddenSubmodelIds, setHiddenSubmodelIds] = useState<ReadonlySet<string>>(() => new Set());
  const [isolatedHiddenPartIds, setIsolatedHiddenPartIds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => { setHiddenSubmodelIds(new Set()); setIsolatedHiddenPartIds(new Set()); setSubmodelsOpen(false); }, [editor.document.id]);
  const submodelGroups = useMemo(() => groupViews(editor.document),
    [editor.document.groups, editor.document.bricks, editor.imported]);
  useEffect(() => { editor.setLocksEnabled?.(submodelAccess); }, [submodelAccess, editor.setLocksEnabled]);
  useEffect(() => {
    const valid = new Set(submodelGroups.map(group => group.id));
    setHiddenSubmodelIds(current => {
      const next = new Set([...current].filter(id => valid.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [submodelGroups]);
  const hiddenPartIds = useMemo(() => submodelAccess ? new Set([
    ...submodelHiddenPartIds(submodelGroups, hiddenSubmodelIds), ...isolatedHiddenPartIds,
  ]) : new Set<string>(), [submodelAccess, submodelGroups, hiddenSubmodelIds, isolatedHiddenPartIds]);
  useEffect(() => {
    if (submodelAccess) return;
    setSubmodelsOpen(false);
    setHiddenSubmodelIds(new Set());
    setIsolatedHiddenPartIds(new Set());
  }, [submodelAccess]);
  const submodelsAvailable = (submodelGroups.length > 0 ||
    editor.document.bricks.length + (editor.imported?.instances.length ?? 0) > 0) && !instructionsOpen && editor.toolMode !== 'delete';
  useEffect(() => { if (!submodelsAvailable) setSubmodelsOpen(false); }, [submodelsAvailable]);
  const setSubmodelsHidden = (ids: readonly string[], hidden: boolean) => {
    if (!submodelAccess) return;
    setHiddenSubmodelIds(current => {
      const next = new Set(current);
      ids.forEach(id => hidden ? next.add(id) : next.delete(id));
      return next;
    });
    if (!hidden) {
      const shown = new Set(submodelGroups.filter(group => ids.includes(group.id)).flatMap(group => group.partIds));
      setIsolatedHiddenPartIds(current => new Set([...current].filter(id => !shown.has(id))));
    }
  };
  const isolateSubmodel = (id: string) => {
    if (!submodelAccess) return;
    const group = submodelGroups.find(group => group.id === id);
    if (!group) return;
    const visible = new Set(group.partIds);
    setHiddenSubmodelIds(new Set());
    setIsolatedHiddenPartIds(new Set([
      ...(editor.imported?.instances.map(part => part.id) ?? []),
      ...editor.document.bricks.map(part => part.id),
    ].filter(partId => !visible.has(partId))));
  };
  return {
    submodelsOpen, setSubmodelsOpen, submodelsAvailable, submodelGroups, hiddenSubmodelIds,
    setHiddenSubmodelIds, setIsolatedHiddenPartIds, hiddenPartIds, setSubmodelsHidden, isolateSubmodel,
  };
}

export type SubmodelVisibility = ReturnType<typeof useSubmodelVisibility>;
