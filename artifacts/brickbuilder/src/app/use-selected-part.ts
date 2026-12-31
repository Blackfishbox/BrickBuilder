import { useMemo } from 'react';
import type { Editor } from './editor-types';
import { BRICK_DEFINITIONS } from '@/features/editor/model';

interface UseSelectedPartOptions {
  editor: Editor;
}

/** Number and preview of the part whose details are shown. */
export function useSelectedPart({ editor }: UseSelectedPartOptions) {
  const selectedLegacy = editor.document.bricks.find(brick => brick.id === editor.selectedId);
  const selectedPartNumber = editor.selectedInstance?.part.ldrawId
    ?? (selectedLegacy ? BRICK_DEFINITIONS[selectedLegacy.type].ldrawId : editor.selectedPart?.ldrawId);
  const selectedPartPreviewModel = useMemo(() => {
    if (!editor.selectedInstance || !editor.imported) return null;
    return { ...editor.imported, instances: [editor.selectedInstance] };
  }, [editor.imported, editor.selectedInstance]);
  return {
    selectedLegacy, selectedPartNumber, selectedPartPreviewModel,
  };
}

export type SelectedPart = ReturnType<typeof useSelectedPart>;
