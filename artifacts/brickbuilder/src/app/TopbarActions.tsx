import { useState } from 'react';
import { Monitor, Moon, Volume2, VolumeX } from 'lucide-react';
import type { GettingStartedTourState } from './use-getting-started-tour';
import type { LanguageMenu } from './use-language-menu';
import type { ProjectActions } from './use-project-actions';
import type { ThemePreference } from './use-theme-preference';
import { CONTROL_SYMBOLS } from '@/features/engine/control-symbols';
import { useI18n } from '@/i18n/I18nProvider';
import { nextColorThemePreference } from '@/platform/color-theme';
import { areSoundEffectsEnabled, setSoundEffectsEnabled } from '@/platform/sound-effects';

interface TopbarActionsProps {
  appearance: ThemePreference;
  language: LanguageMenu;
  projects: ProjectActions;
  tour: GettingStartedTourState;
}

/** Buttons for appearance, sound, language and help. */
export default function TopbarActions({ appearance, language, projects, tour }: TopbarActionsProps) {
  const { theme, themePreference, setThemePreference } = appearance;
  const {
    languageMenuOpen, setLanguageMenuOpen, languageMenuTriggerRef, languageOptionEnRef, languageOptionDeRef,
    selectLanguage, handleLanguageMenuKeyDown,
  } = language;
  const { setProjectMenu } = projects;
  const { tourStep, setGestureHelpOpen, pauseTour } = tour;
  const { locale, t } = useI18n();
  const [soundEnabled, setSoundEnabled] = useState(areSoundEffectsEnabled);
  return (
    <div className="topbar-end">
      <button
        type="button"
        className="theme-toggle"
        onClick={() => setThemePreference(value => nextColorThemePreference(value))}
        aria-label={themePreference === "system"
          ? t("theme.current.system", { appearance: t(theme === "dark" ? "theme.darkTitle" : "theme.lightTitle") })
          : t(themePreference === "dark" ? "theme.current.dark" : "theme.current.light")}
        title={t(themePreference === "system" ? "theme.next.light" :
          themePreference === "light" ? "theme.next.dark" : "theme.next.system")}
        data-testid="button-toggle-theme"
      >
        {themePreference === "system" ? <Monitor size={17} /> :
          themePreference === "dark" ? <Moon size={17} /> : <CONTROL_SYMBOLS.theme size={17} />}
      </button>
      <button
        type="button"
        className="theme-toggle sound-toggle"
        onClick={() => {
          const nextEnabled = !soundEnabled;
          setSoundEffectsEnabled(nextEnabled);
          setSoundEnabled(nextEnabled);
        }}
        aria-label={t(soundEnabled ? "sound.effects.turnOff" : "sound.effects.turnOn")}
        title={t(soundEnabled ? "sound.effects.turnOff" : "sound.effects.turnOn")}
        aria-pressed={soundEnabled}
        data-testid="button-toggle-sound"
      >
        {soundEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
      </button>
      <div className="language-menu">
        <button
          type="button"
          className="theme-toggle language-toggle"
          ref={languageMenuTriggerRef}
          onClick={() => {
            setProjectMenu(false);
            setLanguageMenuOpen(value => !value);
          }}
          aria-label={t("language")}
          title={t("language")}
          aria-expanded={languageMenuOpen}
          aria-controls="language-dropdown"
          aria-haspopup="menu"
          data-testid="button-language-menu"
      >
          <CONTROL_SYMBOLS.language size={18} />
        </button>
        {languageMenuOpen && (
          <div
            className="language-dropdown rise-in"
            id="language-dropdown"
            role="menu"
            aria-label={t("language")}
            onKeyDown={handleLanguageMenuKeyDown}
          >
            <button
              type="button"
              role="menuitemradio"
              ref={languageOptionEnRef}
              aria-checked={locale === "en"}
              data-testid="language-option-en"
              onClick={() => selectLanguage("en")}
            >
              {t("english")}
            </button>
            <button
              type="button"
              role="menuitemradio"
              ref={languageOptionDeRef}
              aria-checked={locale === "de"}
              data-testid="language-option-de"
              onClick={() => selectLanguage("de")}
            >
              {t("german")}
            </button>
          </div>
        )}
      </div>
      <button
        type="button"
        className="theme-toggle gesture-help-toggle"
        onClick={() => {
          if (tourStep !== null) pauseTour();
          setGestureHelpOpen(true);
          setProjectMenu(false);
        }}
        aria-label={t("gesture.help")}
        title={t("gesture.help")}
        aria-haspopup="dialog"
        data-testid="button-gesture-help"
      >
        <CONTROL_SYMBOLS.gestureHelp size={18} />
      </button>
    </div>
  );
}
