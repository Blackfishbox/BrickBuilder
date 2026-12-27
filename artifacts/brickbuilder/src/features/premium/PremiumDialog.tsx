import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Check, Copy, Star } from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";
import { purchasePremium, refreshPremium, restorePremium } from "./store";
import { usePremium } from "./usePremium";

async function copyTextToClipboard(value: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }
  } catch {
    // Try the WebView-compatible fallback below.
  }

  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try { copied = document.execCommand?.("copy") ?? false; }
  finally { textarea.remove(); }
  if (!copied) throw new Error("Clipboard access is unavailable");
}

export default function PremiumDialog({ onClose, previewMode = false }: {
  onClose(): void;
  previewMode?: boolean;
}) {
  const { t } = useI18n();
  const premium = usePremium();
  const isPremiumActive = !previewMode && premium.active;
  const premiumActiveRef = useRef(isPremiumActive);
  premiumActiveRef.current = isPremiumActive;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [pendingMessage, setPendingMessage] = useState(false);
  const [failed, setFailed] = useState(false);
  const [copyingUserId, setCopyingUserId] = useState(false);
  const reload = async () => {
    setBusy(true); setMessage(""); setPendingMessage(false); setFailed(false);
    try { await refreshPremium(); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (!previewMode) void reload();
  }, [previewMode]);
  useEffect(() => {
    if (premium.active && pendingMessage) {
      setMessage("");
      setPendingMessage(false);
      setFailed(false);
    }
  }, [premium.active, pendingMessage]);
  const run = async (restore: boolean) => {
    if (previewMode) return;
    setBusy(true); setMessage(""); setPendingMessage(false); setFailed(false);
    try {
      if (restore) {
        const restored = await restorePremium();
        if (restored === null) {
          setFailed(true); setMessage(t("premium.statusUnverified"));
        } else if (!restored) {
          setMessage(t("premium.notOwned"));
        }
      } else {
        const result = await purchasePremium();
        if (result === "pending" && !premiumActiveRef.current) {
          setMessage(t("premium.pending"));
          setPendingMessage(true);
        }
      }
    } catch {
      setFailed(true);
      setMessage(t(restore ? "premium.statusUnverified" : "premium.purchaseFailed"));
    }
    finally { setBusy(false); }
  };
  const copyUserId = async () => {
    if (previewMode) return;
    if (!premium.appUserId) return;
    setCopyingUserId(true); setMessage(""); setPendingMessage(false); setFailed(false);
    try {
      await copyTextToClipboard(premium.appUserId);
      setMessage(t("premium.userIdCopied"));
    } catch {
      setFailed(true); setMessage(t("premium.userIdCopyFailed"));
    } finally { setCopyingUserId(false); }
  };
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="gesture-guide-dialog premium-dialog" scrollable={false}
      aria-describedby="premium-description" data-testid="dialog-premium"
      onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}
      onInteractOutside={event => { if (busy) event.preventDefault(); }}>
      <DialogHeader className="gesture-guide-header" data-testid="premium-dialog-header">
        <DialogTitle className="gesture-guide-title">{t("premium.title")}</DialogTitle>
      </DialogHeader>
      <div className="gesture-guide-scroll-area premium-dialog-scroll-area" data-testid="premium-dialog-scroll">
        <p id="premium-description">{t("premium.description")}</p>
        <ul className="premium-benefit-list">
          <li aria-describedby="premium-parts-footnote">
            <Check aria-hidden="true" className="premium-benefit-check" size={18} />
            <span>{t("premium.parts")}<sup aria-hidden="true">*</sup></span>
          </li>
          <li><Check aria-hidden="true" className="premium-benefit-check" size={18} /><span>{t("premium.exports")}</span></li>
          <li><Check aria-hidden="true" className="premium-benefit-check" size={18} /><span>{t("premium.photo")}</span></li>
          <li><Check aria-hidden="true" className="premium-benefit-check" size={18} /><span>{t("premium.submodels")}</span></li>
          <li><Check aria-hidden="true" className="premium-benefit-check" size={18} /><span>{t("premium.flex")}</span></li>
          <li><Check aria-hidden="true" className="premium-benefit-check" size={18} /><span>{t("premium.joints")}</span></li>
        </ul>
        <p id="premium-parts-footnote" className="premium-benefit-footnote">
          <span aria-hidden="true">*</span>{t("premium.partsFootnote")}
        </p>
        {isPremiumActive ? <>
          {premium.status === "error" && <p role="alert" data-testid="premium-status-unverified">
            {t("premium.statusUnverifiedOwned")}
          </p>}
          <p role="status">{t("premium.success")}</p>
          <div className="premium-revenuecat-id-row" data-testid="text-premium-revenuecat-id">
            <p className="premium-revenuecat-id-value">
              {t("premium.revenueCatUserId", { id: premium.appUserId ?? t("premium.userIdUnavailable") })}
            </p>
            {premium.appUserId && <button type="button" className="premium-dialog-action flex-chip" disabled={copyingUserId}
              onClick={() => void copyUserId()} data-testid="button-copy-premium-user-id">
              <Copy size={18} aria-hidden="true" />
              {t(copyingUserId ? "premium.working" : "premium.copyUserId")}
            </button>}
            {premium.status === "error" && <button type="button" className="premium-dialog-action flex-chip" disabled={busy}
              onClick={() => void reload()} data-testid="button-premium-retry">
              {t(busy ? "premium.working" : "premium.retry")}
            </button>}
          </div>
        </> : <>
          <div className="premium-purchase-area">
            {previewMode && <p role="status" className="premium-preview-note" data-testid="text-premium-preview-only">{t("premium.previewOnly")}</p>}
            {!previewMode && (premium.status === "error" || (!premium.active && (premium.status === "loading" || premium.status === "idle"))) && <p
              role={premium.status === "error" ? "alert" : "status"}
              data-testid="premium-status-unverified">
              {t(premium.status === "loading" || premium.status === "idle"
                ? "premium.statusChecking"
                : premium.active
                  ? "premium.statusUnverifiedOwned"
                  : "premium.statusUnverified")}
            </p>}
            <p className="premium-price"
              data-testid={previewMode ? "text-premium-preview-price" : premium.package ? "text-premium-price" : "text-premium-unavailable"}>
              {previewMode
                ? t("premium.previewPrice")
                : premium.package
                  ? t("premium.oneTime", { price: premium.package.product.priceString })
                  : t("premium.unavailable")}
            </p>
            <div className="premium-dialog-actions">
              <button type="button" className="premium-dialog-action flex-primary-action premium-purchase-button"
                disabled={previewMode || busy || !premium.package}
                onClick={() => { if (!previewMode) void run(false); }} data-testid="button-premium-purchase">
                <Star aria-hidden="true" className="premium-purchase-star" size={18} fill="currentColor" />
                {t(busy ? "premium.working" : "premium.buy")}
              </button>
              <button type="button" className="premium-dialog-action flex-chip" disabled={previewMode || busy}
                onClick={() => { if (!previewMode) void run(true); }} data-testid="button-premium-restore">
                {t("premium.restore")}
              </button>
              <button type="button" className="premium-dialog-action flex-chip" disabled={previewMode || busy}
                onClick={() => { if (!previewMode) void reload(); }} data-testid="button-premium-retry">
                {t("premium.retry")}
              </button>
            </div>
          </div>
        </>}
        {message && <p role={failed ? "alert" : "status"}>{message}</p>}
      </div>
    </DialogContent>
  </Dialog>;
}
