import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Star } from 'lucide-react';
import SavedProjects from './SavedProjects';
import type { Editor } from './editor-types';
import type { GettingStartedTourState } from './use-getting-started-tour';
import type { ModelImport } from './use-model-import';
import type { PremiumAccess } from './use-premium-access';
import type { ProjectActions } from './use-project-actions';
import { CONTROL_SYMBOLS } from '@/features/engine/control-symbols';
import { isAndroidBuild } from '@/features/privacy/geometry-consent';
import { useI18n } from '@/i18n/I18nProvider';

interface ProjectMenuProps {
  editor: Editor;
  projects: ProjectActions;
  projectPreviews: ReadonlyMap<string, string>;
  formats: ModelImport;
  tour: GettingStartedTourState;
  premiumAccess: PremiumAccess;
  instructionsOpen: boolean;
  onOpenInstructions: () => void;
  onOpenStorage: () => void;
  onOpenPrivacy: () => void;
  onOpenChangelog: () => void;
}

/** Entries that are rarely needed, folded away so that the saved projects come first. */
function MoreActions({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState<string>();
  const entries = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    entries.current?.scrollIntoView?.({ block: "nearest" });
    let current = true;
    void import('@/features/changelog/releases').then(({ RELEASES }) => { if (current) setVersion(RELEASES[0]?.version); })
      .catch(() => undefined);
    return () => { current = false; };
  }, [open]);
  return <>
    <button type="button" className="popover-action popover-more" aria-expanded={open} aria-controls="project-menu-more"
      onClick={() => setOpen(value => !value)} data-testid="button-project-more">
      <CONTROL_SYMBOLS.moreActions size={20} aria-hidden="true" /> {t("project.more")} <ChevronDown size={20} aria-hidden="true" />
    </button>
    {open && <div ref={entries} id="project-menu-more" className="popover-more-actions">
      {children}
      {version && <small data-testid="text-app-version">{t("project.version", { version })}</small>}
    </div>}
  </>;
}

/** Project title with the menu for projects, import, export and dialogs. */
export default function ProjectMenu({
  editor, projects, projectPreviews, formats, tour, premiumAccess, instructionsOpen, onOpenInstructions, onOpenStorage,
  onOpenPrivacy, onOpenChangelog,
}: ProjectMenuProps) {
  const {
    displayedProjectName, projectNameDraft, setProjectNameDraft, projectNameEditing, setProjectNameEditing,
    projectMenu, setProjectMenu, projectMenuOpenerRef, projectMenuRef, closeProjectMenu, setConfirmNew,
  } = projects;
  const { setFormatsOpen, setFormatsMode, openMenuImportPicker } = formats;
  const { tourStep, advanceTour } = tour;
  const { premium, setPremiumOpen, previewPremium } = premiumAccess;
  const { t } = useI18n();
  return (
    <div className="project-wrap" ref={projectMenuRef}
      onKeyDown={event => {
        if (event.key !== "Escape" || !projectMenu) return;
        event.preventDefault();
        event.stopPropagation();
        closeProjectMenu(true);
      }}>
      <button
        type="button"
        className="project-title-button"
        onClick={(event) => {
          if (projectMenu) {
            closeProjectMenu();
            return;
          }
          projectMenuOpenerRef.current = event.currentTarget;
          setProjectMenu(true);
        }}
        aria-expanded={projectMenu}
        aria-controls="project-menu"
        data-testid="button-project-menu"
        data-tour-target={tourStep === 7 || (tourStep === 8 || tourStep === 9) && !instructionsOpen ? "true" : undefined}
      >
        <CONTROL_SYMBOLS.appLogo size={18} />
        <span className="project-title" data-testid="text-project-name">{displayedProjectName}</span>
        <ChevronDown size={15} />
      </button>
      {projectMenu && (
      <div
        id="project-menu"
        className="project-popover rise-in"
        onFocusCapture={(event) => {
          if (event.target instanceof HTMLElement) {
            event.target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
          }
        }}
      >
          <div className="project-popover-actions">
          <label className="rename-label" htmlFor="project-name">{t("project.name")}</label>
          <input
            id="project-name"
            className="project-name-input"
            value={projectNameEditing ? projectNameDraft : displayedProjectName}
            onFocus={() => {
              setProjectNameDraft(editor.projectName);
              setProjectNameEditing(true);
            }}
            onChange={(event) => setProjectNameDraft(event.target.value)}
            onBlur={(event) => {
              const name = event.currentTarget.value.trim();
              setProjectNameEditing(false);
              if (name) {
                setProjectNameDraft(name);
                editor.setProjectName(name);
              } else {
                setProjectNameDraft(editor.projectName);
              }
            }}
            maxLength={48}
            data-testid="input-project-name"
          />
          <button type="button" className="popover-action" onClick={() => setConfirmNew(true)} data-testid="button-new-project">
            <CONTROL_SYMBOLS.newProject size={20} aria-hidden="true" /> {t("project.newAction")}
          </button>
          <button type="button" className="popover-action" onClick={openMenuImportPicker} data-testid="button-open-import">
            <CONTROL_SYMBOLS.importProject size={20} aria-hidden="true" /> {t("project.import")}
          </button>
          <button type="button" className="popover-action" onClick={() => { setFormatsMode('export'); setFormatsOpen(true); setProjectMenu(false); }} data-testid="button-open-export">
            <CONTROL_SYMBOLS.exportProject size={20} aria-hidden="true" /> {t("project.export")}
          </button>
          <button type="button" className="popover-action" onClick={() => {
            onOpenInstructions();
            setProjectMenu(false);
            if (tourStep === 7) advanceTour();
          }} data-testid="button-open-instructions"
          data-tour-target={tourStep === 7 || (tourStep === 8 || tourStep === 9) && !instructionsOpen ? "true" : undefined}>
            <CONTROL_SYMBOLS.instructions size={20} aria-hidden="true" /> {t("project.instructions")}
          </button>
          {isAndroidBuild() && !premium.active && (premium.status === "ready" || premium.status === "error") && (
            <button type="button" className="popover-action" onClick={() => { setPremiumOpen(true); setProjectMenu(false); }}
              data-testid="button-open-premium">
              <Star size={20} aria-hidden="true" /> {t(premium.status === "error" ? "premium.retry" : "premium.buy")}
            </button>
          )}
          <MoreActions>
            <button type="button" className="popover-action" onClick={() => { onOpenStorage(); setProjectMenu(false); }} data-testid="button-open-storage">
              <CONTROL_SYMBOLS.storage size={20} aria-hidden="true" /> {t("project.storage")}
            </button>
            <button type="button" className="popover-action" onClick={() => { onOpenPrivacy(); setProjectMenu(false); }} data-testid="button-open-privacy">
              <CONTROL_SYMBOLS.privacy size={20} aria-hidden="true" /> {t(isAndroidBuild() ? "project.privacySettings" : "project.privacy")}
            </button>
            {!isAndroidBuild() && (
              <a
                className="popover-action"
                href="https://play.google.com/store/apps/details?id=brickbuilder.blackfishbox.de"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="link-android-app"
              >
                <CONTROL_SYMBOLS.androidAppLink size={20} aria-hidden="true" /> {t("project.androidApp")}
              </a>
            )}
            {isAndroidBuild() && premium.active && (
              <button type="button" className="popover-action" onClick={() => { setPremiumOpen(true); setProjectMenu(false); }}
                data-testid="button-open-premium">
                <Star size={20} aria-hidden="true" /> {t("premium.menu")}
              </button>
            )}
            {import.meta.env.DEV && !isAndroidBuild() && (
              <button type="button" className="popover-action" onClick={() => {
                  previewPremium();
                setProjectMenu(false);
              }} data-testid="button-preview-android-premium">
                <Star size={20} aria-hidden="true" /> {t("premium.previewOpen")}
              </button>
            )}
            <button type="button" className="popover-action" onClick={() => { onOpenChangelog(); setProjectMenu(false); }} data-testid="button-open-changelog">
              <CONTROL_SYMBOLS.changelog size={20} aria-hidden="true" /> {t("project.changelog")}
            </button>
          </MoreActions>
          </div>
          <SavedProjects editor={editor} projects={projects} previews={projectPreviews} />
        </div>
      )}
    </div>
  );
}
