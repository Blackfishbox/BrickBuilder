import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/i18n/I18nProvider";
import { isAndroidBuild } from "@/features/privacy/geometry-consent";
import { GESTURE_GUIDE_SECTIONS, HELP_BUTTON_SECTIONS, HELP_MODE_OVERVIEW } from "./gesture-guide";
import TourLanguageChoice from "./TourLanguageChoice";

export default function GestureHelpDialog({
  onClose,
  welcome = false,
  onStartTour = () => {},
  onDismissWelcome = () => {},
  canResumeTour = false,
}: {
  onClose(): void;
  welcome?: boolean;
  onStartTour?(): void;
  onDismissWelcome?(): void;
  canResumeTour?: boolean;
}) {
  const { t } = useI18n();

  const close = () => {
    if (welcome) onDismissWelcome();
    onClose();
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className="gesture-guide-dialog" scrollable={false} data-testid="dialog-gesture-help">
        {welcome ? (
          <div className="getting-started-welcome">
            <DialogHeader className="gesture-guide-header">
              <DialogTitle className="gesture-guide-title">{t("gettingStarted.welcome.title")}</DialogTitle>
              <DialogDescription className="gesture-guide-intro">{t("gettingStarted.welcome.description")}</DialogDescription>
            </DialogHeader>
            <div className="getting-started-language-row">
              <span>{t("gettingStarted.languageLabel")}</span>
              <TourLanguageChoice />
            </div>
            <div className="getting-started-welcome-actions">
              <button type="button" className="getting-started-primary" onClick={onStartTour} data-testid="button-tour-start">
                {t("gettingStarted.start")}
              </button>
              <button type="button" onClick={() => { onDismissWelcome(); onClose(); }} data-testid="button-tour-not-now">
                {t("gettingStarted.notNow")}
              </button>
            </div>
          </div>
        ) : <div className="gesture-guide-scroll-area">
          <DialogHeader className="gesture-guide-header text-left">
            <DialogTitle className="gesture-guide-title">{t("gesture.title")}</DialogTitle>
          </DialogHeader>
          <DialogDescription className="gesture-guide-intro">{t("gesture.intro")}</DialogDescription>
          <div className="gesture-guide-sections">
            <div className="getting-started-guide-card" data-testid="getting-started-guide-entry">
              <div>
                <strong>{t("gettingStarted.title")}</strong>
                <p>{t(canResumeTour ? "gettingStarted.resumeDescription" : "gettingStarted.guideDescription")}</p>
              </div>
              <button type="button" className="getting-started-primary" onClick={onStartTour} data-testid="button-tour-start">
                {t(canResumeTour ? "gettingStarted.resume" : "gettingStarted.start")}
              </button>
            </div>
            <section aria-labelledby="help-mode-overview">
              <h3 id="help-mode-overview">{t("help.section.modes")}</h3>
              <div className="gesture-guide-modes">
                {HELP_MODE_OVERVIEW.map(({ icon: Icon, title, description }) => (
                  <article className="gesture-guide-mode" key={title}>
                    <span className="gesture-guide-button-visual" aria-hidden="true">{Icon && <Icon size={18} />}</span>
                    <div><strong>{t(title)}</strong><p>{t(description)}</p></div>
                  </article>
                ))}
              </div>
            </section>
            {HELP_BUTTON_SECTIONS.map(section => (
              <section key={section.title} aria-labelledby={`help-section-${section.title}`}>
                <h3 id={`help-section-${section.title}`}>{t(section.title)}</h3>
                <ul className="gesture-guide-buttons">
                {section.buttons.filter(item =>
                  (!item.pwaOnly || !isAndroidBuild()) && (!item.androidOnly || isAndroidBuild()))
                  .map(({ icon: Icon, title, description, additionalDescription }, index) => (
                    <li key={`${title}-${index}`} className={Icon ? undefined : "gesture-guide-text-only"}>
                      {Icon && <span className="gesture-guide-button-visual" aria-hidden="true"><Icon size={17} /></span>}
                      <div>
                        <strong>{t(title)}</strong>
                        <p>{t(description)}</p>
                        {additionalDescription && <p>{t(additionalDescription)}</p>}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {GESTURE_GUIDE_SECTIONS.map(section => (
              <section key={section.title} aria-labelledby={`gesture-section-${section.title}`}>
                <h3 id={`gesture-section-${section.title}`}>{t(section.title)}</h3>
                <ul>
                  {section.gestures.map(gesture => (
                    <li key={gesture.title}>
                      <strong>{t(gesture.title)}</strong>
                      <p>{t(gesture.description)}</p>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>}
      </DialogContent>
    </Dialog>
  );
}
