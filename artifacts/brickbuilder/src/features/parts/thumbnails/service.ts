import { resolveColor } from "../../formats/colors";
import catalogManifest from "../../catalog/manifest.json";
import { getCatalogState } from "../../catalog/state";
import type { LibraryPart } from "../types";
import { ThumbnailQueue } from "./queue";
import { thumbnailModel } from "./model";
import { renderThumbnail } from "./render";
import { codeBuild } from "@/platform/code-build";
import { loadPartImage, partImageKey, savePartImage } from "@/storage/part-images";

type Input = { part: LibraryPart; revision: string; color: string };
const queue = new ThumbnailQueue<Input>(async ({ part, revision, color }, signal) => {
  const model = await thumbnailModel(part, revision, signal);
  signal.throwIfAborted();
  return renderThumbnail(model, color);
});
/** An app update that changes the drawing code never shows old pictures. */
const build = codeBuild(import.meta.url);

/** The saved picture, without looking for the geometry of the part first. */
export async function savedThumbnail(ldrawId: string, hex: string, code: string | undefined): Promise<string | undefined> {
  return build ? loadPartImage(partImageKey(ldrawId, hex, code), build) : undefined;
}

export async function requestThumbnail(
  part: LibraryPart, revision: string, hex: string, code: string | undefined, signal: AbortSignal,
): Promise<string> {
  const known = code ? resolveColor(code) : undefined;
  const color = known && known.hex.toLowerCase() === hex.toLowerCase() ? code!
    : /^#[a-f0-9]{6}$/i.test(hex) ? `0x2${hex.slice(1)}` : undefined;
  if (!color) throw new Error("Vorschaufarbe nicht verfügbar.");
  // Mapping arrival may resolve previously unknown fixed geometry colors, too.
  const catalog = getCatalogState().index && catalogManifest.version;
  const source = JSON.stringify([part.id, part.file, revision, color, known?.alpha, catalog]);
  const drawn = queue.peek(source);
  if (drawn) return drawn;
  // Pictures drawn before the catalog is there are not final.
  const key = build && catalog ? partImageKey(part.ldrawId, hex, code) : undefined;
  const saved = key && await loadPartImage(key, build!, source);
  signal.throwIfAborted();
  if (saved) return saved;
  const image = await queue.request(source, { part, revision, color }, signal);
  if (key) void savePartImage(key, build!, source, image);
  return image;
}
