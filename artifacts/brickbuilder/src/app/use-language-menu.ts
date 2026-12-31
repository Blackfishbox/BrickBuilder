import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from 'react';
import { useI18n } from '@/i18n/I18nProvider';

/** Language dropdown with keyboard and outside-click handling. */
export function useLanguageMenu() {
  const { locale, setLocale } = useI18n();
  const [languageMenuOpen, setLanguageMenuOpen] = useState(false);
  const languageMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const languageOptionEnRef = useRef<HTMLButtonElement | null>(null);
  const languageOptionDeRef = useRef<HTMLButtonElement | null>(null);
  const selectLanguage = (language: "en" | "de") => {
    setLocale(language);
    setLanguageMenuOpen(false);
    languageMenuTriggerRef.current?.focus();
  };
  const handleLanguageMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const options = [languageOptionEnRef.current, languageOptionDeRef.current];
    if (event.key === "Enter" || event.key === " ") {
      const activeOption = options.find(option => option === document.activeElement);
      if (!activeOption) return;
      event.preventDefault();
      activeOption.click();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const activeIndex = options.indexOf(document.activeElement as HTMLButtonElement | null);
    const nextIndex = event.key === "Home"
      ? 0
      : event.key === "End"
        ? options.length - 1
        : (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
    options[nextIndex]?.focus();
  };
  useEffect(() => {
    if (!languageMenuOpen) return;
    (locale === "en" ? languageOptionEnRef : languageOptionDeRef).current?.focus();
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || event.target.closest(".language-menu")) return;
      setLanguageMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLanguageMenuOpen(false);
        languageMenuTriggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer, true);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer, true);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [languageMenuOpen]);
  return {
    languageMenuOpen, setLanguageMenuOpen, languageMenuTriggerRef, languageOptionEnRef, languageOptionDeRef,
    selectLanguage, handleLanguageMenuKeyDown,
  };
}

export type LanguageMenu = ReturnType<typeof useLanguageMenu>;
