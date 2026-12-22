import { useI18n } from "@/i18n/I18nProvider";

export default function TourLanguageChoice() {
  const { locale, setLocale, t } = useI18n();

  return (
    <div className="tour-language-choice" role="group" aria-label={t("gettingStarted.languageLabel")}>
      <button
        type="button"
        aria-pressed={locale === "de"}
        onClick={() => setLocale("de")}
        data-testid="button-tour-language-de"
      >
        DE
      </button>
      <button
        type="button"
        aria-pressed={locale === "en"}
        onClick={() => setLocale("en")}
        data-testid="button-tour-language-en"
      >
        EN
      </button>
    </div>
  );
}
