import { useMemo, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/i18n/I18nProvider";
import { isAndroidBuild } from "@/features/privacy/geometry-consent";
import type { ToolMode } from "@/features/editor/model";
import type { MessageId } from "@/i18n/messages";
import { GESTURE_GUIDE_SECTIONS, HELP_BUTTON_SECTIONS, HELP_MODE_OVERVIEW, type HelpButtonItem } from "./gesture-guide";
import TourLanguageChoice from "./TourLanguageChoice";

interface HelpSection {
  title: MessageId;
  icons: boolean;
  items: readonly HelpButtonItem[];
}

/** All sections; the gestures of the mode in use come first. */
function helpSections(toolMode: ToolMode): HelpSection[] {
  const android = isAndroidBuild();
  const gestures = GESTURE_GUIDE_SECTIONS.map(({ title, mode, gestures: items }) => ({ title, mode, icons: false, items }));
  return [
    ...gestures.filter(section => section.mode === toolMode),
    { title: "help.section.modes", icons: true, items: HELP_MODE_OVERVIEW },
    ...HELP_BUTTON_SECTIONS.map(({ title, buttons }) => ({
      title, icons: true, items: buttons.filter(item => (!item.pwaOnly || !android) && (!item.androidOnly || android)),
    })),
    ...gestures.filter(section => section.mode !== toolMode),
  ];
}

export default function GestureHelpDialog({
  onClose,
  toolMode = "view",
  welcome = false,
  onStartTour = () => {},
  onDismissWelcome = () => {},
  canResumeTour = false,
}: {
  onClose(): void;
  toolMode?: ToolMode;
  welcome?: boolean;
  onStartTour?(): void;
  onDismissWelcome?(): void;
  canResumeTour?: boolean;
}) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const sections = useMemo(() => helpSections(toolMode), [toolMode]);
  const [opened, setOpened] = useState<ReadonlySet<MessageId>>(() => new Set([sections[0].title]));
  const words = query.toLocaleLowerCase(locale).split(/\s+/).filter(Boolean);
  const searching = words.length > 0;
  const matches = (...ids: (MessageId | undefined)[]) => {
    const text = ids.map(id => id ? t(id) : "").join(" ").toLocaleLowerCase(locale);
    return words.every(word => text.includes(word));
  };
  const shown = !searching ? sections : sections.map(section => matches(section.title) ? section : {
    ...section, items: section.items.filter(item => matches(item.title, item.description, item.additionalDescription)),
  }).filter(section => section.items.length);
  const toggle = (title: MessageId) => setOpened(current => {
    const next = new Set(current);
    if (!next.delete(title)) next.add(title);
    return next;
  });

  const close = () => {
    if (welcome) onDismissWelcome();
    onClose();
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className="gesture-guide-dialog" scrollable={false} data-testid="dialog-gesture-help"
        onOpenAutoFocus={event => {
          // On a touch screen the search field would bring up the keyboard, which covers half of the help.
          if (welcome || !window.matchMedia?.("(pointer: coarse)").matches) return;
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}>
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
            <label className="search-field gesture-guide-search">
              <Search size={16} aria-hidden="true" />
              <span className="sr-only">{t("help.search")}</span>
              <input type="search" value={query} placeholder={t("help.search")} data-testid="input-help-search"
                onChange={event => setQuery(event.currentTarget.value)} />
            </label>
            {!searching && <div className="getting-started-guide-card" data-testid="getting-started-guide-entry">
              <div>
                <strong>{t("gettingStarted.title")}</strong>
                <p>{t(canResumeTour ? "gettingStarted.resumeDescription" : "gettingStarted.guideDescription")}</p>
              </div>
              <button type="button" className="getting-started-primary" onClick={onStartTour} data-testid="button-tour-start">
                {t(canResumeTour ? "gettingStarted.resume" : "gettingStarted.start")}
              </button>
            </div>}
            {searching && !shown.length && <p className="gesture-guide-empty" role="status" data-testid="help-no-results">
              {t("help.noResults")}</p>}
            {shown.map(section => {
              const open = searching || opened.has(section.title);
              return <section key={section.title} aria-labelledby={`help-section-${section.title}`}>
                <details open={open}>
                  <summary onClick={event => {
                    event.preventDefault();
                    if (!searching) toggle(section.title);
                  }}>
                    <h3 id={`help-section-${section.title}`}>{t(section.title)}</h3>
                    <ChevronDown size={16} aria-hidden="true" />
                  </summary>
                  <ul className={section.icons ? "gesture-guide-buttons" : undefined}>
                    {section.items.map(({ icon: Icon, title, description, additionalDescription }, index) => (
                      <li key={`${title}-${index}`} className={section.icons && !Icon ? "gesture-guide-text-only" : undefined}>
                        {Icon && <span className="gesture-guide-button-visual" aria-hidden="true"><Icon size={17} /></span>}
                        <div>
                          <strong>{t(title)}</strong>
                          <p>{t(description)}</p>
                          {additionalDescription && <p>{t(additionalDescription)}</p>}
                        </div>
                      </li>
                    ))}
                  </ul>
                </details>
              </section>;
            })}
          </div>
        </div>}
      </DialogContent>
    </Dialog>
  );
}
