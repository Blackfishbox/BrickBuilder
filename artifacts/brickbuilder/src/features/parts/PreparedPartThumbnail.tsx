import { useEffect, useState } from "react";
import { Box, ImageOff, LoaderCircle } from "lucide-react";
import type { ImportedModel } from "../formats/types";
import { appearanceCode } from "../editor/ldraw-editing";
import "./parts-library.css";

type Props = {
  model: ImportedModel;
  partId: string;
  color: string;
  colorCode?: string;
  renderAlways?: boolean;
};

export default function PreparedPartThumbnail({ model, partId, color, colorCode, renderAlways = false }: Props) {
  const [compactLandscape, setCompactLandscape] = useState(false);
  const [image, setImage] = useState<{ key: string; src?: string; failed?: boolean }>();
  const key = JSON.stringify([partId, color, colorCode]);
  const shouldRender = renderAlways || compactLandscape;

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(orientation: landscape) and (max-height: 560px)");
    const update = () => setCompactLandscape(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    if (!shouldRender) return;
    let active = true;
    setImage(undefined);
    void import("./thumbnails/render").then(({ renderThumbnail }) => {
      if (!active) return undefined;
      const size = renderAlways ? { width: 80, height: 60 } : { width: 112, height: 84 };
      return renderThumbnail(model, appearanceCode(color, colorCode), undefined, size);
    }).then(src => {
      if (active && src) setImage({ key, src });
    }).catch(() => {
      if (active) setImage({ key, failed: true });
    });
    return () => { active = false; };
  }, [shouldRender, renderAlways, key, model, color, colorCode]);

  const current = shouldRender && image?.key === key ? image : undefined;
  return <span className={`prepared-part-thumbnail${current ? " is-ready" : ""}`} aria-hidden="true">
    {current?.src ? <img src={current.src} alt="" draggable={false} />
      : shouldRender && !current?.failed ? <LoaderCircle size={19} className="spin" />
        : current?.failed ? <ImageOff size={19} />
        : <Box size={26} />}
  </span>;
}
