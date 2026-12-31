import type { CSSProperties } from 'react';
import type { Editor } from './editor-types';
import type { ColorTool } from './use-color-tool';
import type { EditorDrawers } from './use-editor-drawers';
import type { GettingStartedTourState } from './use-getting-started-tour';
import type { ToolMode } from '@/features/editor/model';
import { CONTROL_SYMBOLS } from '@/features/engine/control-symbols';
import { useI18n } from '@/i18n/I18nProvider';

interface MobileDockProps {
  editor: Editor;
  drawers: EditorDrawers;
  tour: GettingStartedTourState;
  colors: ColorTool;
  onSetMode: (mode: ToolMode) => void;
}

/** Bottom bar with tool modes, colors and parts on phones. */
export default function MobileDock({ editor, drawers, tour, colors, onSetMode }: MobileDockProps) {
  const { partsOpen, openPartsDrawer, openColorDrawer } = drawers;
  const { mobileTourLayout, tourStep, tourSelectionModeChosen } = tour;
  const { selectedColor } = colors;
  const { t } = useI18n();
  return (
    <nav className="mobile-dock" aria-label={t("editor.workspace")}>
      <button type="button" className="dock-history" onClick={editor.undo} disabled={!editor.canUndo || editor.toolMode === 'view'} aria-label={t("history.undo")} data-testid="mobile-button-undo"><CONTROL_SYMBOLS.undo size={19} /></button>
      <button type="button" className={`dock-tool ${editor.toolMode === 'view' ? 'active' : ''}`} onClick={() => onSetMode('view')} aria-pressed={editor.toolMode === 'view'} data-testid="mobile-button-view"><CONTROL_SYMBOLS.viewMode size={18} /><span>{t("editor.viewMode")}</span></button>
      <button type="button" className={`dock-tool ${editor.toolMode === 'build' ? 'active' : ''}`} onClick={() => onSetMode('build')} aria-pressed={editor.toolMode === 'build'} data-testid="mobile-button-build"><CONTROL_SYMBOLS.buildMode size={18} /><span>{t("editor.buildMode")}</span></button>
      <button type="button" className={`dock-tool ${editor.toolMode === 'select' ? 'active' : ''}`} onClick={() => onSetMode('select')} aria-pressed={editor.toolMode === 'select'} data-testid="mobile-button-select" data-tour-target={tourStep === 3 && !tourSelectionModeChosen && mobileTourLayout ? "true" : undefined}><CONTROL_SYMBOLS.selectMode size={18} /><span>{t("editor.selectMode")}</span></button>
      <button type="button" className={`dock-tool dock-delete ${editor.toolMode === 'delete' ? 'active' : ''}`} onClick={() => onSetMode('delete')} aria-pressed={editor.toolMode === 'delete'} data-testid="mobile-button-delete"><CONTROL_SYMBOLS.deleteMode size={17} /><span>{t("editor.deleteMode")}</span></button>
      <button
        type="button"
        className="dock-color"
        onClick={event => openColorDrawer(event.currentTarget)}
        aria-label={t("editor.partColor")}
        data-testid="mobile-button-colors" data-tour-target={tourStep === 6 && mobileTourLayout ? "true" : undefined}
      >
        <span className="dock-color-dot" style={{ '--swatch-color': selectedColor.value } as CSSProperties}><CONTROL_SYMBOLS.colorMode size={13} /></span>
        <span>{t("editor.colorMode")}</span>
      </button>
      <button type="button" className="dock-parts" onClick={(event) => openPartsDrawer(event.currentTarget)} data-testid="mobile-button-parts" data-tour-target={tourStep === 0 && !partsOpen && mobileTourLayout ? "true" : undefined}><CONTROL_SYMBOLS.partsTool size={19} /><span>{t("editor.partsTool")}</span></button>
      <button type="button" className="dock-history" onClick={editor.redo} disabled={!editor.canRedo || editor.toolMode === 'view'} aria-label={t("history.redo")} data-testid="mobile-button-redo"><CONTROL_SYMBOLS.redo size={19} /></button>
    </nav>
  );
}
