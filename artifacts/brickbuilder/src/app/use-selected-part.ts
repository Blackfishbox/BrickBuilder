import { useMemo } from 'react';
import type { Editor } from './editor-types';
import { BRICK_DEFINITIONS } from '@/features/editor/model';
import { IDENTITY } from '@/features/formats/ldraw/parser';
import type { Affine } from '@/features/formats/types';
import { useI18n } from '@/i18n/I18nProvider';

interface UseSelectedPartOptions {
  editor: Editor;
}

const LEGACY_NAMES = { 'brick-2x4': 'brick.classic', 'brick-2x2': 'brick.square', 'brick-1x2': 'brick.narrow' } as const;

/** Number, name and preview of the part whose details are shown. */
export function useSelectedPart({ editor }: UseSelectedPartOptions) {
  const { t } = useI18n();
  const selectedLegacy = editor.document.bricks.find(brick => brick.id === editor.selectedId);
  const selectedPartNumber = editor.selectedInstance?.part.ldrawId
    ?? (selectedLegacy ? BRICK_DEFINITIONS[selectedLegacy.type].ldrawId : editor.selectedPart?.ldrawId);
  const selectedPartName = editor.selectedInstance?.part.name?.replace(/\s+/g, ' ').trim()
    || (selectedLegacy && !editor.selectedInstance ? t(LEGACY_NAMES[selectedLegacy.type]) : t('editor.part'));
  const selectedPartPreviewModel = useMemo(() => {
    if (!editor.selectedInstance || !editor.imported) return null;
    // Shown like in the catalog, however the part is turned in the model.
    return { ...editor.imported, instances: [{ ...editor.selectedInstance, matrix: [...IDENTITY] as Affine }] };
  }, [editor.imported, editor.selectedInstance]);
  return {
    selectedLegacy, selectedPartNumber, selectedPartName, selectedPartPreviewModel,
  };
}

export type SelectedPart = ReturnType<typeof useSelectedPart>;
