import { errorText } from "@/i18n/error-text";
import type { Editor } from './editor-types';
import type { EditorDrawers } from './use-editor-drawers';
import type { GettingStartedTourState } from './use-getting-started-tour';
import { useOnline } from './use-online';
import { DialogCloseButton } from '@/components/ui/dialog';
import { useCatalog } from '@/features/catalog/client';
import GettingStartedTour from '@/features/engine/GettingStartedTour';
import InventoryPanel from '@/features/inventory/InventoryPanel';
import PartsLibrary from '@/features/parts/PartsLibrary';
import { useI18n } from '@/i18n/I18nProvider';

function isTutorialTwoByTwoPart(ldrawId: string): boolean {
  return ldrawId.replace(/\\/g, "/").split("/").pop()?.replace(/\.dat$/i, "").toLowerCase() === "3003";
}

interface PartsDrawerProps {
  editor: Editor;
  drawers: EditorDrawers;
  tour: GettingStartedTourState;
}

/** Parts library and parts list as a dialog. */
export default function PartsDrawer({ editor, drawers, tour }: PartsDrawerProps) {
  const { setPartsOpen, partsTab, setPartsTab, partsDrawerRef } = drawers;
  const { tourStep, advanceTour, pauseTour, skipTour } = tour;
  const { locale, t } = useI18n();
  const online = useOnline();
  const catalog = useCatalog();
  return (
    <div className="drawer-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) setPartsOpen(false); }}>
      <section className="parts-drawer parts-picker app-dialog-surface rise-in" ref={partsDrawerRef} tabIndex={-1} onFocusCapture={event => {
        if (event.target instanceof HTMLElement) {
          event.target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        }
      }} role="dialog" aria-modal="true" aria-labelledby="parts-title" data-testid="drawer-parts">
        <div className="drawer-handle" />
        <div className="drawer-heading">
          <div><p className="popover-eyebrow">{t("editor.partsSection")}</p><h2 id="parts-title">{t("editor.partSelectionHeading")}</h2></div>
          <DialogCloseButton onClick={() => setPartsOpen(false)} label={t("editor.closeParts")} data-testid="button-close-parts" />
        </div>
        <div className="dialog-scroll-content" data-testid="parts-scroll-content">
        {tourStep !== null && <GettingStartedTour placement="inline" step={tourStep} onPause={pauseTour} onSkip={skipTour} onFinish={skipTour} />}
        <div className="inv-tabs" role="tablist" aria-label={t("editor.partsSource")} onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const target = event.key === 'Home' ? 'ldraw' : event.key === 'End' ? 'inventory' : partsTab === 'ldraw' ? 'inventory' : 'ldraw';
          setPartsTab(target);
          window.document.getElementById(`tab-${target}`)?.focus();
        }}>
          <button type="button" role="tab" id="tab-ldraw" tabIndex={partsTab === 'ldraw' ? 0 : -1} aria-controls="panel-ldraw" aria-selected={partsTab === 'ldraw'} onClick={() => setPartsTab('ldraw')} data-testid="tab-ldraw">{t("editor.offlineCatalogTab")}</button>
          <button type="button" role="tab" id="tab-inventory" tabIndex={partsTab === 'inventory' ? 0 : -1} aria-controls="panel-inventory" aria-selected={partsTab === 'inventory'} onClick={() => setPartsTab('inventory')} data-testid="tab-inventory">{t("editor.inventoryListTab")}</button>
        </div>
        {editor.partLoading && <p role="status">{t("editor.loadingGeometry")}</p>}
        {editor.partError && <p role="alert" className="plib-error">{errorText(editor.partError, locale)}</p>}
        {partsTab === 'inventory' ? (
          <div id="panel-inventory" role="tabpanel" aria-labelledby="tab-inventory">
            <InventoryPanel
              document={editor.document}
              selected={editor.selectedInventory}
              onSelect={async choice => {
                const success = await editor.selectInventoryPart(choice);
                return success;
              }}
              onSpread={editor.spreadInventoryParts}
              onReplace={editor.replacePartsInventory}
              onSelected={() => { if (tourStep !== 0) setPartsOpen(false); }}
            />
          </div>
        ) : (
        <div id="panel-ldraw" role="tabpanel" aria-labelledby="tab-ldraw" aria-label={t("editor.ldrawLibrary")}>
            <PartsLibrary
              online={online}
              highlightSearch={tourStep === 0}
              selectedPartId={editor.selectedPart?.ldrawId}
              selectedColor={editor.selectedColor}
              selectedColorCode={editor.selectedColorCode}
              paletteRevision={catalog.status}
              loading={editor.partLoading}
              selectionError={editor.partError && errorText(editor.partError, locale)}
              onSelect={async part => {
                const success = await editor.selectLibraryPart(part);
                if (success) {
                  const matchesTourPart = isTutorialTwoByTwoPart(part.ldrawId);
                  if (tourStep !== 0 || matchesTourPart) setPartsOpen(false);
                  if (tourStep === 0 && matchesTourPart) advanceTour();
                }
                return success;
              }}
              onPlaceQuantity={tourStep === 0 ? undefined : async (part, quantity) => {
                const success = await editor.placeLibraryQuantity(part, quantity);
                if (success) {
                  setPartsOpen(false);
                }
                return success ? true : undefined;
              }}
            />
          </div>
        )}
        <p className="drawer-footnote"><span className="local-lock" /> {t("editor.morePartsOffline")}</p>
        </div>
      </section>
    </div>
  );
}
