import { errorText } from "@/i18n/error-text";
import { useEffect, useRef, useState } from "react";
import { liveQuery } from "dexie";
import { ImageOff, LoaderCircle, RefreshCw } from "lucide-react";
import { builderDatabase } from "@/storage/database";
import PartThumbnail from "../parts/PartThumbnail";
import type { LibraryPart } from "../parts/types";
import { cachedThumbnailSource } from "../parts/thumbnails/snapshot-source";
import { observeThumbnail } from "../parts/thumbnails/visibility";
import { useI18n } from "@/i18n/I18nProvider";

type LocalPart = { ldrawId: string; part?: LibraryPart; revision?: string; error?: string };

/** Inventory stays local-only; catalog search explicitly opts into visible-row acquisition. */
export default function InventoryThumbnail({ ldrawId, color, colorCode, acquireMissing = false }: {
  ldrawId: string; color: string; colorCode: string; acquireMissing?: boolean;
}) {
  const { locale, t } = useI18n();
  const [local, setLocal] = useState<LocalPart>();
  const [saved, setSaved] = useState<{ key: string; image?: string }>();
  const host = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [retry, setRetry] = useState(0);
  const [download, setDownload] = useState<{ id: string; error?: string }>();
  useEffect(() => acquireMissing && host.current ? observeThumbnail(host.current, setVisible) : undefined, [acquireMissing]);
  const waiting = acquireMissing && !visible && typeof IntersectionObserver !== "undefined";
  const key = JSON.stringify([ldrawId, color, colorCode]);
  // A saved picture needs neither the geometry of the part nor the renderer.
  useEffect(() => {
    if (waiting) return;
    let active = true;
    void import("../parts/thumbnails/service").then(service => service.savedThumbnail(ldrawId, color, colorCode))
      .catch(() => undefined).then(image => { if (active) setSaved({ key, image }); });
    return () => { active = false; };
  }, [key, waiting]);
  const picture = saved?.key === key ? saved.image : undefined;
  const geometryNeeded = !waiting && !picture && (saved?.key === key || local?.ldrawId === ldrawId);
  useEffect(() => {
    if (!geometryNeeded) return;
    const subscription = liveQuery(async (): Promise<LocalPart> => {
      const parts = await builderDatabase.libraryParts.where("ldrawId").equals(ldrawId).toArray();
      for (const part of parts) {
        const pkg = await builderDatabase.partPackages.get(part.packageId);
        if (pkg) return { ldrawId, part, revision: `${pkg.version}:${pkg.sha256}` };
      }
      const cached = await cachedThumbnailSource(ldrawId);
      if (cached) return { ldrawId, ...cached };
      return { ldrawId, error: t("thumbnail.noLocalGeometry") };
    }).subscribe({
      next: setLocal,
      error: () => setLocal({ ldrawId, error: t("thumbnail.readError") }),
    });
    return () => subscription.unsubscribe();
  }, [ldrawId, geometryNeeded]);
  const current = local?.ldrawId === ldrawId ? local : undefined;
  useEffect(() => {
    if (!acquireMissing || !geometryNeeded || !current?.error) return;
    const controller = new AbortController();
    setDownload({ id: ldrawId });
    void import("../parts/thumbnails/acquire").then(module => {
      controller.signal.throwIfAborted();
      return module.acquireThumbnailGeometry(ldrawId, controller.signal);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setDownload({
        id: ldrawId, error: errorText(error, locale, t("thumbnail.loadError")),
      });
    });
    return () => controller.abort();
  }, [acquireMissing, geometryNeeded, ldrawId, current?.error, retry]);
  const downloadError = download?.id === ldrawId ? download.error : undefined;
  const acquiring = acquireMissing && visible && Boolean(current?.error) && !downloadError;
  if (picture) {
    const label = t("thumbnail.partPreview", { id: ldrawId });
    return <span ref={host} className="plib-thumbnail-host">
      <span className="plib-thumbnail is-ready" role="img" aria-label={label} title={label} data-testid={`thumbnail-${ldrawId}`}>
        <img src={picture} width={80} height={60} alt="" draggable={false} />
      </span>
    </span>;
  }
  if (current?.part && current.revision) {
    return <span ref={host} className="plib-thumbnail-host">
      <PartThumbnail part={current.part} revision={current.revision} color={color} colorCode={colorCode} />
    </span>;
  }
  const label = acquiring ? t("thumbnail.geometryLoading") : current?.error ? t("thumbnail.unavailable") : t("thumbnail.loading");
  return <span ref={host} className="plib-thumbnail-host">
    <span className="plib-thumbnail" role="img" aria-label={downloadError ?? label} title={downloadError ?? current?.error ?? label}>
    {current?.error && !acquiring ? <ImageOff size={18} aria-hidden="true" />
      : <LoaderCircle size={18} className="spin" aria-hidden="true" />}
    </span>
    {acquireMissing && downloadError && <button type="button" className="plib-preview-retry"
      aria-label={t("thumbnail.reloadPart", { id: ldrawId })} title={downloadError}
      onClick={() => setRetry(value => value + 1)}><RefreshCw size={16} /></button>}
    {acquireMissing && downloadError && <small className="plib-preview-error" role="alert">{downloadError}</small>}
  </span>;
}
