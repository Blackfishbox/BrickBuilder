import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Monitor, Moon, Settings, Volume2, VolumeX } from 'lucide-react';
import type { GettingStartedTourState } from './use-getting-started-tour';
import type { LanguageMenu } from './use-language-menu';
import type { ProjectActions } from './use-project-actions';
import type { ThemePreference } from './use-theme-preference';
import { CONTROL_SYMBOLS } from '@/features/engine/control-symbols';
import { useI18n } from '@/i18n/I18nProvider';
import { useAndroidBackLayer } from '@/platform/android-back';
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsRef = useRef<HTMLDivElement>(null);
  const settingsTriggerRef = useRef<HTMLButtonElement>(null);
  const closeSettings = () => {
    setSettingsOpen(false);
    setLanguageMenuOpen(false);
  };
  useAndroidBackLayer(settingsOpen, closeSettings);
  useEffect(() => {
    if (!settingsOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !settingsRef.current?.contains(event.target)) closeSettings();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      // The list of languages inside closes first.
      if (event.key !== "Escape" || languageMenuOpen) return;
      closeSettings();
      settingsTriggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", closeOutside, true);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [settingsOpen, languageMenuOpen]);
  return (
    <div className="topbar-end">
      {/* One button with labelled entries on phones, where the project name needs the room; separate buttons elsewhere. */}
      <div className="topbar-settings" ref={settingsRef}>
      <button
        type="button"
        className="theme-toggle topbar-settings-trigger"
        ref={settingsTriggerRef}
        onClick={() => {
          setProjectMenu(false);
          if (settingsOpen) closeSettings();
          else setSettingsOpen(true);
        }}
        aria-label={t("topbar.settings")}
        title={t("topbar.settings")}
        aria-expanded={settingsOpen}
        aria-controls="topbar-settings"
        data-testid="button-topbar-settings"
      >
        <Settings size={18} />
      </button>
      <div className="topbar-settings-items" id="topbar-settings" data-open={settingsOpen}>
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
        <span className="topbar-setting-label">{t("theme.setting", { value: t(`theme.value.${themePreference}`) })}</span>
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
        <span className="topbar-setting-label">{t(soundEnabled ? "sound.on" : "sound.off")}</span>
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
          <span className="topbar-setting-label">{t("language.setting", { value: t(locale === "de" ? "german" : "english") })}
            <ChevronDown size={16} aria-hidden="true" /></span>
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
      </div>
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
