import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, EyeDashed, FileDown, ListOrdered, Pencil, Plus, ScanSquare, Trash2 } from "lucide-react";
import { AppLogo } from "@/features/engine/control-symbols";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useI18n } from "@/i18n/I18nProvider";
import type { MessageId } from "@/i18n/messages";

export default function InstructionsHelpDialog({ onClose }: { onClose(): void }) {
  const { t } = useI18n();
  const action = (icon: ReactNode | null, titleKey: MessageId, descriptionKey: MessageId) => (
    <li key={titleKey} className={icon ? undefined : "gesture-guide-text-only"}
      data-testid={`instruction-help-action-${titleKey}`}>
      {icon && <span className="gesture-guide-button-visual" aria-hidden="true">{icon}</span>}
      <div>
        <strong>{t(titleKey)}</strong>
        <p>{t(descriptionKey)}</p>
      </div>
    </li>
  );

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="gesture-guide-dialog instruction-guide-dialog" scrollable={false}
        id="instructions-help" data-testid="dialog-instructions-help">
        <div className="gesture-guide-scroll-area">
          <DialogHeader className="gesture-guide-header">
            <DialogTitle className="gesture-guide-title">{t("instruction.helpTitle")}</DialogTitle>
          </DialogHeader>
          <DialogDescription className="gesture-guide-intro">{t("instruction.helpIntro")}</DialogDescription>
          <div className="gesture-guide-sections instruction-guide-sections">
            <section>
              <h3>{t("instruction.help.previewTitle")}</h3>
              <ul className="gesture-guide-buttons">
                {action(null, "instruction.help.dragTitle", "instruction.help.drag")}
                {action(null, "instruction.resetRotation", "instruction.help.resetRotation")}
                {action(<span className="instruction-guide-arrow-pair"><ChevronsLeft size={16} /><ChevronsRight size={16} /></span>,
                  "instruction.help.navigateTitle", "instruction.help.navigate")}
              </ul>
            </section>
            <section>
              <h3>{t("instruction.help.editTitle")}</h3>
              <ul className="gesture-guide-buttons">
                {action(<Pencil size={18} />, "instruction.edit", "instruction.help.edit")}
                {action(<Plus size={18} />, "instruction.addStep", "instruction.help.addStep")}
                {action(<ListOrdered size={18} />, "instruction.autoGenerate", "instruction.help.generateSteps")}
                {action(<span className="instruction-guide-arrow-pair"><ChevronLeft size={16} /><ChevronRight size={16} /></span>,
                  "instruction.help.reorderTitle", "instruction.help.reorderSteps")}
                {action(<Trash2 size={18} />, "instruction.deleteStep", "instruction.help.deleteSteps")}
              </ul>
            </section>
            <section>
              <h3>{t("instruction.help.displayTitle")}</h3>
              <ul className="gesture-guide-buttons">
                {action(<ScanSquare size={18} />, "instruction.highlightLabel", "instruction.help.highlight")}
                {action(<EyeDashed size={18} />, "instruction.fadePreviousLabel", "instruction.help.fade")}
                {action(<AppLogo size={22} />, "instruction.footerBrandingLabel", "instruction.help.branding")}
              </ul>
            </section>
            <section>
              <h3>{t("instruction.help.partsTitle")}</h3>
              <ul className="gesture-guide-buttons">
                {action(null, "instruction.help.filterPartsTitle", "instruction.help.filterParts")}
                {action(null, "instruction.help.assignPartsTitle", "instruction.help.assignParts")}
              </ul>
            </section>
            <section>
              <h3>{t("instruction.help.pdfTitle")}</h3>
              <ul className="gesture-guide-buttons">
                {action(<FileDown size={18} />, "instruction.exportPdf", "instruction.help.normalPdf")}
                {action(<FileDown size={18} />, "instruction.exportStudioPdf", "instruction.help.studioPdf")}
              </ul>
            </section>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
