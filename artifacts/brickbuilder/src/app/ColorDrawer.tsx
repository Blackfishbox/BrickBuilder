import ColorPicker from './ColorPicker';
import type { Editor } from './editor-types';
import type { ColorTool } from './use-color-tool';
import type { EditorDrawers } from './use-editor-drawers';
import type { GettingStartedTourState } from './use-getting-started-tour';
import type { PartSelection } from './use-part-selection';
import { DialogCloseButton } from '@/components/ui/dialog';
import GettingStartedTour from '@/features/engine/GettingStartedTour';
import { useI18n } from '@/i18n/I18nProvider';

interface ColorDrawerProps {
  editor: Editor;
  drawers: EditorDrawers;
  tour: GettingStartedTourState;
  selection: PartSelection;
  colors: ColorTool;
}

/** Color picker as a dialog. */
export default function ColorDrawer({ editor, drawers, tour, selection, colors }: ColorDrawerProps) {
  const { colorDrawerRef, closeColorDrawer } = drawers;
  const { tourStep, pauseTour, skipTour } = tour;
  const { rotationTargetIds } = selection;
  const { t } = useI18n();
  return (
    <div className="drawer-scrim color-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) closeColorDrawer(); }}>
      <section className="color-drawer app-dialog-surface rise-in" ref={colorDrawerRef} onFocusCapture={event => {
        if (event.target instanceof HTMLElement) {
          event.target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        }
      }} role="dialog" aria-modal="true" aria-labelledby="colors-title" data-testid="drawer-colors">
        <div className="drawer-handle" />
        <div className="drawer-heading">
          <div><p className="popover-eyebrow">{t("editor.sectionColor")}</p><h2 id="colors-title">{t("color.title")}</h2></div>
          <DialogCloseButton onClick={closeColorDrawer} label={t("color.close")} data-testid="button-close-colors" />
        </div>
        <div className="dialog-scroll-content" data-testid="color-scroll-content">
        {tourStep !== null && <GettingStartedTour placement="inline" step={tourStep} onPause={pauseTour} onSkip={skipTour} onFinish={skipTour} />}
        {rotationTargetIds.length > 1 && <p className="color-evidence-status" data-testid="text-color-selection-count">
          {t("color.multiSelectionHint", { count: rotationTargetIds.length })}
        </p>}
        {editor.selectedInstance && <p className="color-evidence-status">{t("color.additionalHelp")}</p>}
        <ColorPicker editor={editor} drawers={drawers} tour={tour} selection={selection} colors={colors} mobile />
        </div>
      </section>
    </div>
  );
}
