import { useState, type ReactNode } from "react";
import { EyeDashed, FileDown, ScanSquare } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AppLogo } from "@/features/engine/control-symbols";
import { useI18n } from "@/i18n/I18nProvider";
import type { ExportOptions } from "./export-options";

interface Props {
  options: ExportOptions;
  canCustomizeBranding: boolean;
  /** Shown on Android without Premium. */
  showPageLimit: boolean;
  studioAvailable: boolean;
  exportDisabled: boolean;
  exportIsTourTarget: boolean;
  resume?: { restart: boolean; onRestartChange(restart: boolean): void };
  resumeUnreadable: boolean;
  onToggle(name: keyof ExportOptions): void;
  onExport(studioLayout: boolean): void;
  onClose(): void;
}

/** Everything that only concerns the PDF, kept apart from editing the steps. */
export default function InstructionPdfDialog({
  options, canCustomizeBranding, showPageLimit, studioAvailable, exportDisabled, exportIsTourTarget,
  resume, resumeUnreadable, onToggle, onExport, onClose,
}: Props) {
  const { t } = useI18n();
  const [studioLayout, setStudioLayout] = useState(false);
  const studio = studioAvailable && studioLayout;
  const state = (on: boolean) => ({ state: t(on ? "instruction.on" : "instruction.off") });
  const optionSwitch = (name: keyof ExportOptions, testId: string, icon: ReactNode, text: string, label: string, disabled = false, title?: string) => (
    <button type="button" className="ins-ghost ins-highlight" role="switch" aria-checked={options[name]} aria-label={label} title={title}
      disabled={disabled} onClick={() => onToggle(name)} data-testid={testId}>
      {icon}
      <span>{text}</span>
      <i className="ins-switch-track" aria-hidden="true"><i /></i>
    </button>
  );
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="gesture-guide-dialog ins-shell-dialog" scrollable={false} id="instructions-pdf" data-testid="dialog-instructions-pdf">
        <div className="gesture-guide-scroll-area">
          <DialogHeader className="gesture-guide-header">
            <DialogTitle className="gesture-guide-title">{t("instruction.pdfDialogTitle")}</DialogTitle>
          </DialogHeader>
          <DialogDescription className="gesture-guide-intro">{t("instruction.pdfDialogIntro")}</DialogDescription>
          {studioAvailable && (
            <fieldset className="ins-pdf-layout">
              <legend>{t("instruction.pdfLayout")}</legend>
              {([[false, "brickbuilder", "instruction.normalPdfLabel", "instruction.normalPdfHint"],
                [true, "studio", "instruction.studioPdfShort", "instruction.studioPdfHint"]] as const).map(([value, id, label, hint]) => (
                <label key={id}>
                  <input type="radio" name="instruction-pdf-layout" checked={studio === value} onChange={() => setStudioLayout(value)}
                    data-testid={`radio-instructions-${id}-pdf`} />
                  <span><b>{t(label)}</b><small>{t(hint)}</small></span>
                </label>
              ))}
            </fieldset>
          )}
          <div className="ins-options" role="group" aria-label={t("instruction.help.displayTitle")}>
            {optionSwitch("highlight", "button-instructions-highlight", <ScanSquare size={18} aria-hidden="true" />,
              t("instruction.highlightLabel"), t("instruction.highlight", state(options.highlight)))}
            {optionSwitch("fadePreviousParts", "button-instructions-fade", <EyeDashed size={18} aria-hidden="true" />,
              t("instruction.fadePreviousLabel"), t("instruction.fadePrevious", state(options.fadePreviousParts)))}
            {optionSwitch("showBranding", "button-instructions-footer-branding", <AppLogo size={18} />,
              t("instruction.footerBrandingLabel"), t("instruction.footerBranding", state(options.showBranding)), !canCustomizeBranding,
              t(canCustomizeBranding ? "instruction.footerBrandingLabel" : "instruction.footerBrandingPremium"))}
          </div>
          {showPageLimit && <p className="ins-hint" data-testid="text-instructions-pdf-limit">{t("premium.pdfLimit")}</p>}
          {resume && (
            <div className="ins-resume-cache" data-testid="instructions-resume-cache">
              <p role="status">{t("instruction.resume.available")}</p>
              <label>
                <input type="checkbox" checked={resume.restart} onChange={event => resume.onRestartChange(event.target.checked)}
                  data-testid="checkbox-instructions-restart-export" />
                {t("instruction.resume.restart")}
              </label>
            </div>
          )}
          {resumeUnreadable && (
            <div className="ins-resume-cache" role="status" data-testid="status-instructions-resume-unavailable">
              {t("instruction.resume.unavailable")}
            </div>
          )}
          <div className="ins-pdf-actions">
            <button type="button" className="ins-primary" onClick={() => onExport(studio)} disabled={exportDisabled}
              aria-label={t(studio ? "instruction.exportStudioPdf" : "instruction.exportPdf")} data-testid="button-instructions-export-pdf"
              data-tour-target={exportIsTourTarget ? "true" : undefined}>
              <FileDown size={16} aria-hidden="true" /> {t("instruction.exportPdfShort")}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
