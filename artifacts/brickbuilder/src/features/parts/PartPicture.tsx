import { errorText } from "@/i18n/error-text";
import { useEffect, useRef, useState } from "react";
import { Box, ImageOff, LoaderCircle } from "lucide-react";
import type { BuilderDocument } from "../editor/model";
import type { InstructionPart } from "../instructions/parts";
import { observeThumbnail } from "./thumbnails/visibility";
import { useI18n } from "@/i18n/I18nProvider";

interface Props {
  document: BuilderDocument;
  entry: InstructionPart;
  /** Part number for the spoken description. */
  number: string;
  testId?: string;
}

/** Small picture of a part in a list. It is only drawn while its row is in view. */
export default function PartPicture({ document, entry, number, testId }: Props) {
  const { locale, t } = useI18n();
  const host = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [result, setResult] = useState<{ source: unknown; key: string; image?: string; error?: string }>();
  const source = entry.kind === "imported" ? document.imported?.resources : undefined;

  useEffect(() => host.current ? observeThumbnail(host.current, setVisible) : undefined, []);
  // Moving a part or assigning it to a step leaves its picture as it is.
  useEffect(() => {
    if (!visible) { setResult(undefined); return; }
    const controller = new AbortController();
    const show = (next: { image?: string; error?: string }) => {
      if (!controller.signal.aborted) setResult({ source, key: entry.key, ...next });
    };
    void import("../instructions/part-images")
      .then(({ instructionPartImage }) => instructionPartImage(document, entry, controller.signal))
      .then(image => show({ image }))
      .catch((error: unknown) => show({ error: errorText(error, locale, t("thumbnail.unavailable")) }));
    return () => controller.abort();
  }, [entry.key, visible, source, t]);

  const current = visible && result && result.source === source && result.key === entry.key ? result : undefined;
  const unavailable = typeof IntersectionObserver === "undefined" || Boolean(current?.error);
  const label = current?.image ? t("thumbnail.partPreview", { id: number })
    : unavailable ? t("thumbnail.unavailable") : visible ? t("thumbnail.loading") : t("thumbnail.whenVisible");
  return <span ref={host} className={`rotation-selection-preview${current?.image ? " is-ready" : ""}`}
    role="img" aria-label={label} title={current?.error ?? label} data-testid={testId}>
    {current?.image ? <img src={current.image} width={48} height={36} alt="" draggable={false} />
      : unavailable ? <ImageOff size={16} aria-hidden="true" />
        : visible ? <LoaderCircle size={16} className="spin" aria-hidden="true" />
          : <Box size={16} aria-hidden="true" />}
  </span>;
}
