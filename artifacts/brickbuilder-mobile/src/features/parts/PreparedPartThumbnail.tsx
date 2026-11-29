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
};

export default function PreparedPartThumbnail({ model, partId, color, colorCode }: Props) {
  const [compactLandscape, setCompactLandscape] = useState(false);
  const [image, setImage] = useState<{ key: string; src?: string; failed?: boolean }>();
  const key = JSON.stringify([partId, color, colorCode]);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(orientation: landscape) and (max-height: 560px)");
    const update = () => setCompactLandscape(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    if (!compactLandscape) return;
    let active = true;
    setImage(undefined);
    void import("./thumbnails/render").then(({ renderThumbnail }) => {
      if (!active) return undefined;
      return renderThumbnail(model, appearanceCode(color, colorCode), undefined, { width: 112, height: 84 });
    }).then(src => {
      if (active && src) setImage({ key, src });
    }).catch(() => {
      if (active) setImage({ key, failed: true });
    });
    return () => { active = false; };
  }, [compactLandscape, key, model, color, colorCode]);

  const current = compactLandscape && image?.key === key ? image : undefined;
  return <span className={`prepared-part-thumbnail${current ? " is-ready" : ""}`} aria-hidden="true">
    {current?.src ? <img src={current.src} alt="" draggable={false} />
      : compactLandscape && !current?.failed ? <LoaderCircle size={19} className="spin" />
        : current?.failed ? <ImageOff size={19} />
        : <Box size={26} />}
  </span>;
}
