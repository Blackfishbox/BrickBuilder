import { useEffect } from "react";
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

/** Shown when the new project could not be saved. */
export default function NewProjectDialog({ editor, projects }: NewProjectDialogProps) {
  const { setNewProjectFailed, startProject } = projects;
  const close = () => setNewProjectFailed(false);
  const { locale, t } = useI18n();
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setNewProjectFailed(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [setNewProjectFailed]);
  return (
    <div className="modal-scrim">
      <section className="confirm-card app-dialog-surface rise-in" role="alertdialog" aria-modal="true" aria-labelledby="new-project-title" data-testid="dialog-new-project">
        <div className="confirm-icon"><CONTROL_SYMBOLS.newProject size={21} /></div>
        <h2 id="new-project-title">{t("editor.newProject")}</h2>
        <p role="alert" data-testid="status-new-project-error">{errorText(editor.newProjectError ?? t("project.newSaveFailed"), locale)}</p>
        <div className="confirm-actions">
          <button type="button" className="cancel-button" onClick={close} data-testid="button-cancel-new">{t("editor.cancelNew")}</button>
          <button type="button" className="confirm-button" onClick={() => void startProject()} data-testid="button-confirm-new">
            {t("project.retryNew")}
          </button>
        </div>
        <DialogCloseButton className="confirm-dialog-close" onClick={close} label={t("editor.closeNew")} data-testid="button-close-new" />
      </section>
    </div>
  );
}
