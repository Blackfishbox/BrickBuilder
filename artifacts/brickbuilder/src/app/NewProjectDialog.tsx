import { errorText } from "@/i18n/error-text";
import type { Editor } from './editor-types';
import type { ProjectActions } from './use-project-actions';
import { DialogCloseButton } from '@/components/ui/dialog';
import { CONTROL_SYMBOLS } from '@/features/engine/control-symbols';
import { useI18n } from '@/i18n/I18nProvider';

interface NewProjectDialogProps {
  editor: Editor;
  projects: ProjectActions;
}

/** Asks before starting a new project. */
export default function NewProjectDialog({ editor, projects }: NewProjectDialogProps) {
  const { setConfirmNew, startProject } = projects;
  const { locale, t } = useI18n();
  return (
    <div className="modal-scrim">
      <section className="confirm-card app-dialog-surface rise-in" role="dialog" aria-modal="true" aria-labelledby="new-project-title" data-testid="dialog-new-project">
        <div className="confirm-icon"><CONTROL_SYMBOLS.newProject size={21} /></div>
        <h2 id="new-project-title">{t("editor.chooseNew")}</h2>
        <p>{t("editor.keepEditing")}</p>
        {editor.newProjectError && <p role="alert" data-testid="status-new-project-error">{errorText(editor.newProjectError, locale)}</p>}
        <div className="confirm-actions">
          <button type="button" className="cancel-button" onClick={() => setConfirmNew(false)} data-testid="button-cancel-new">{t("editor.cancelNew")}</button>
          <button type="button" className="confirm-button" onClick={() => void startProject()} data-testid="button-confirm-new">
            {editor.newProjectError ? t("project.retryNew") : t("editor.confirmNew")}
          </button>
        </div>
        <DialogCloseButton className="confirm-dialog-close" onClick={() => setConfirmNew(false)} label={t("editor.closeNew")} data-testid="button-close-new" />
      </section>
    </div>
  );
}
