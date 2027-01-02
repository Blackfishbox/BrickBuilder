import { Box, Trash2 } from 'lucide-react';
import type { Editor } from './editor-types';
import type { ProjectActions } from './use-project-actions';
import { useI18n } from '@/i18n/I18nProvider';
import type { Locale } from '@/i18n/messages';
import { isGeneratedProjectName } from '@/i18n/project-name';

/** "today, 14:32", "yesterday, 09:05" or a date, in the language of the app. */
export function projectDate(value: string, locale: Locale, now = new Date()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const day = (time: Date) => new Date(time.getFullYear(), time.getMonth(), time.getDate()).getTime();
  const days = Math.round((day(date) - day(now)) / 86_400_000);
  if (days !== 0 && days !== -1) return date.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  const word = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day');
  return `${word}, ${date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}`;
}

/** The projects on this device with preview, size and date; the open one is marked. */
export default function SavedProjects({ editor, projects, previews }: {
  editor: Editor; projects: ProjectActions; previews: ReadonlyMap<string, string>;
}) {
  const { openProject, setDeletingProject } = projects;
  const { locale, t } = useI18n();
  return (
    <div className="saved-projects" aria-label={t("editor.savedProjects")}>
      <p>{t("project.device")}</p>
      {editor.projects.length ? editor.projects.map(project => {
        const active = project.id === editor.document.id;
        const name = isGeneratedProjectName(project.name) ? t("project.new") : project.name;
        const preview = previews.get(project.id);
        return (
          <div key={project.id} className={`saved-project-row${active ? ' is-active' : ''}`}>
            <button
              type="button"
              className="saved-project"
              title={name}
              aria-current={active || undefined}
              onClick={() => void openProject(project.id)}
              data-testid={`button-open-project-${project.id}`}
            >
              <i className="saved-project-preview" aria-hidden="true">
                {preview ? <img src={preview} alt="" decoding="async" /> : <Box size={20} />}
              </i>
              <span className="saved-project-copy">
                <span className="saved-project-name">{name}</span>
                <small>
                  {t(project.brickCount === 1 ? "project.savedCount.one" : "project.savedCount", { count: project.brickCount })}
                  {" · "}{active ? <b>{t("project.open")}</b> : projectDate(project.updatedAt, locale)}
                </small>
              </span>
            </button>
            {!active && <button type="button" className="saved-project-delete" onClick={() => setDeletingProject(project)}
              aria-label={t("project.delete", { name })} title={t("project.delete", { name })}
              data-testid={`button-menu-delete-project-${project.id}`}>
              <Trash2 size={17} aria-hidden="true" />
            </button>}
          </div>
        );
      }) : <span className="no-saved-projects">{t("project.empty")}</span>}
    </div>
  );
}
