import { useEffect, useRef, useState } from "react";
import { Box, ImageOff, LoaderCircle } from "lucide-react";
import type { ImportedModel } from "../formats/types";
import { appearanceCode } from "../editor/ldraw-editing";
import { observeThumbnail } from "./thumbnails/visibility";
import "./parts-library.css";

type Props = {
  model: ImportedModel;
  partId: string;
  color: string;
  colorCode?: string;
};

const SIZE = { width: 112, height: 84 };
const KEPT_IMAGES = 24;
/** Recent images per set of geometry, so that selecting a part again shows its image at once. */
const recent = new WeakMap<ImportedModel["resources"], Map<string, string>>();

function remembered(model: ImportedModel): Map<string, string> {
  let images = recent.get(model.resources);
  if (!images) recent.set(model.resources, images = new Map());
  return images;
}

/** Image of a part whose geometry is already loaded. Drawn only while it is on the screen. */
export default function PreparedPartThumbnail({ model, partId, color, colorCode }: Props) {
  const host = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [image, setImage] = useState<{ key: string; src?: string; failed?: boolean }>();
  const instance = model.instances[0];
  const key = JSON.stringify([partId, instance?.reference, instance?.part.status, color, colorCode]);

  useEffect(() => host.current ? observeThumbnail(host.current, setVisible) : undefined, []);
  useEffect(() => {
    if (!visible) return;
    const known = remembered(model).get(key);
    if (known) { setImage({ key, src: known }); return; }
    let active = true;
    void import("./thumbnails/render").then(({ renderThumbnail }) => {
      if (!active) return;
      const src = renderThumbnail(model, appearanceCode(color, colorCode), undefined, SIZE);
      const images = remembered(model);
      images.set(key, src);
      if (images.size > KEPT_IMAGES) images.delete(images.keys().next().value!);
      setImage({ key, src });
    }).catch(() => {
      if (active) setImage({ key, failed: true });
    });
    return () => { active = false; };
  // Moving a part changes the model, but not how the part looks.
  }, [visible, key, model.resources]);

  const current = image?.key === key ? image : undefined;
  return <span ref={host} className={`prepared-part-thumbnail${current ? " is-ready" : ""}`} aria-hidden="true">
    {current?.src ? <img src={current.src} alt="" draggable={false} />
      : current?.failed ? <ImageOff size={19} />
        : visible ? <LoaderCircle size={19} className="spin" />
          : <Box size={26} />}
  </span>;
}
