import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useEffect, useRef, useState } from "react";
import { Star } from "lucide-react";
import { GEOMETRY_API, isAndroidBuild, setRemoteGeometryEnabled, storedGeometryConsent } from "./geometry-consent";
import { useI18n } from "@/i18n/I18nProvider";
import { usePremium } from "../premium/usePremium";
import "./privacy-dialog.css";

function syncPolicyTheme(frame: HTMLIFrameElement | null) {
  const frameDocument = frame?.contentDocument;
  if (!frameDocument?.documentElement) return;
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const frameRoot = frameDocument.documentElement;
  frameRoot.classList.toggle("dark", root.classList.contains("dark"));
  const background = styles.getPropertyValue("--background").trim();
  if (background) {
    const backgroundColor = `hsl(${background})`;
    frameRoot.style.setProperty("background-color", backgroundColor);
    if (frameDocument.body) frameDocument.body.style.setProperty("background-color", backgroundColor);
  }
  for (const token of ["--background", "--card", "--foreground", "--muted-foreground", "--border", "--primary"]) {
    const value = styles.getPropertyValue(token).trim();
    if (value) frameRoot.style.setProperty(token, value);
  }
}

export default function PrivacyDialog({ onClose, onOpenPremium }: { onClose(): void; onOpenPremium(): void }) {
  const { t } = useI18n();
  const premium = usePremium();
  const [, setSaved] = useState(0);
  // Without Premium the option is always off and cannot be switched on.
  const enabled = premium.active && storedGeometryConsent();
  const [error, setError] = useState("");
  const policyFrame = useRef<HTMLIFrameElement>(null);
  const policyPath = isAndroidBuild() ? "privacy.html?platform=android" : "privacy.html";
  const geometryInfo = t("privacy.geometryInfo", { api: GEOMETRY_API });
  const apiStart = geometryInfo.indexOf(GEOMETRY_API);
  useEffect(() => {
    const refreshTheme = () => syncPolicyTheme(policyFrame.current);
    refreshTheme();
    const observer = new MutationObserver(refreshTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="privacy-dialog max-w-3xl w-[calc(100%-24px)] p-3 sm:p-5" aria-describedby={undefined}>
      <DialogHeader className="privacy-dialog-header"><DialogTitle>{t(isAndroidBuild() ? "privacy.title" : "privacy.policyTitle")}</DialogTitle></DialogHeader>
      {isAndroidBuild() && <section className="privacy-geometry-consent rounded-md border text-sm">
        <label className="privacy-geometry-consent-toggle flex min-h-12 items-center gap-3 font-medium">
          <input type="checkbox" className="h-6 w-6 shrink-0" checked={enabled}
            disabled={!premium.active}
            onChange={event => {
              const value = event.target.checked;
              if (setRemoteGeometryEnabled(value)) { setSaved(count => count + 1); setError(""); }
               else setError(t("privacy.saveFailed"));
            }} />
          {t("privacy.loadGeometry")}
        </label>
        {!premium.active && <div className="privacy-premium-required" role="note"
          data-testid={premium.status === "ready" ? "privacy-premium-required" : "privacy-premium-unverified"}>
          <Star className="privacy-premium-required-star" size={17} aria-hidden="true" />
          <span>{t(premium.status === "ready"
            ? "privacy.geometryPremiumRequired"
            : premium.status === "loading" || premium.status === "idle"
              ? "privacy.geometryPremiumChecking"
              : "privacy.geometryPremiumUnverified")}</span>
          <button type="button" className="privacy-premium-action" data-testid="button-open-premium-from-privacy"
            onClick={onOpenPremium}>
            {t(premium.status === "ready" ? "privacy.openPremium" : "privacy.checkPremium")}
          </button>
        </div>}
        <p>{apiStart < 0 ? geometryInfo : <>
          {geometryInfo.slice(0, apiStart)}
          <strong>{GEOMETRY_API}</strong>
          {geometryInfo.slice(apiStart + GEOMETRY_API.length)}
        </>}</p>
        <p className="mt-2">{t("privacy.geometryInfo2")}</p>
        {error && <p role="alert">{error}</p>}
      </section>}
      <iframe ref={policyFrame} onLoad={() => syncPolicyTheme(policyFrame.current)}
        title={t("privacy.frameTitle")}
        src={`${import.meta.env.BASE_URL}${policyPath}`}
        className="privacy-policy-frame mt-3 w-full rounded-md border-0"
        style={{ height: isAndroidBuild() ? "min(55dvh, 620px)" : "min(72dvh, 800px)" }} />
    </DialogContent>
  </Dialog>;
}
