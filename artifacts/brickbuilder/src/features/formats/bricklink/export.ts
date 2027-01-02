import { BRICK_DEFINITIONS, type BuilderDocument } from "@/features/editor/model";
import { refreshedCatalogModel } from "@/features/catalog/refresh-model";
import { catalogPalette } from "../colors";
import { resolvePartMapping } from "@/features/parts/bricklink-evidence";

/** Parts without a certain BrickLink part number or color. */
export interface PartsListIssue { reference: string; name?: string; color: string; quantity: number; missing: "part" | "color" }
export class BrickLinkExportError extends Error {
  /** `exportable` counts the parts that could still be listed without the others. */
  constructor(public issues: PartsListIssue[], public exportable = 0) {
    super("Keine Datei erstellt: Für Teile oder Farben fehlen eindeutige BrickLink-Zuordnungen. Ein unvollständiger Export würde falsche Mengen liefern.");
    this.name = "BrickLinkExportError";
  }
}
interface Lot { partId: string; colorId: number; quantity: number }

/**
 * Count placed root instances, never geometry primitives or unused inventory. Parts without a certain
 * number stop the export, unless the user has seen them and wants the list without them.
 */
export function exportBrickLink(document: BuilderDocument, skipUnknown = false): Uint8Array {
  const lots = new Map<string, Lot>();
  const issues = new Map<string, PartsListIssue>();
  const add = (reference: string, color: string, partId?: string, colorId?: number, name?: string) => {
    const missing = !partId || !/^[a-z0-9_-]{1,80}$/i.test(partId)
      ? "part" as const
      : colorId === undefined || !Number.isSafeInteger(colorId) || colorId < 0
        ? "color" as const : undefined;
    if (missing) {
      const key = JSON.stringify([reference, color, missing]);
      const issue = issues.get(key) ?? { reference, ...(name && { name }), color, missing, quantity: 0 };
      issue.quantity++; issues.set(key, issue);
      return;
    }
    const key = JSON.stringify([partId, colorId]);
    const lot = lots.get(key) ?? { partId: partId!, colorId: colorId!, quantity: 0 };
    lot.quantity++; lots.set(key, lot);
  };
  // Re-evaluate saved evidence against the loaded catalog without editing the model.
  const model = document.imported ? refreshedCatalogModel(document.imported) : undefined;
  for (const instance of model?.instances ?? []) {
    const mapping = instance.part.mapping;
    add(instance.reference, instance.color?.name ?? `LDraw ${instance.colorCode}`,
      mapping?.status === "confirmed" ? mapping.candidates[0]?.brickLinkId : undefined,
      instance.color?.catalog?.status === "ambiguous" ? undefined : instance.color?.brickLinkId,
      instance.part.name?.replace(/\s+/g, " "));
  }
  const palette = catalogPalette();
  for (const brick of document.bricks) {
    const reference = `${BRICK_DEFINITIONS[brick.type].ldrawId}.dat`;
    const mapping = resolvePartMapping(reference);
    // Legacy custom RGB colors are never rounded to a nearby purchasable color.
    const colors = new Set(palette.filter(color => color.alpha === 255 &&
      color.hex.toLowerCase() === brick.color.toLowerCase() && color.brickLinkId !== undefined)
      .map(color => color.brickLinkId!));
    add(reference, brick.color, mapping.status === "confirmed" ? mapping.candidates[0]?.brickLinkId : undefined,
      colors.size === 1 ? [...colors][0] : undefined);
  }
  if (issues.size && (!skipUnknown || !lots.size)) {
    throw new BrickLinkExportError([...issues.values()], [...lots.values()].reduce((sum, lot) => sum + lot.quantity, 0));
  }
  if (!lots.size) throw new Error("Das aktuelle Modell enthält keine Teile zum Exportieren.");
  // No condition, price, wanted-list ID or seller preference is imposed.
  const rows = [...lots.values()].sort((a, b) => a.partId.localeCompare(b.partId, "en") || a.colorId - b.colorId);
  const xml = ['<?xml version="1.0" encoding="UTF-8"?>', "<INVENTORY>",
    ...rows.map(lot => `  <ITEM>\r\n    <ITEMTYPE>P</ITEMTYPE>\r\n    <ITEMID>${lot.partId}</ITEMID>\r\n    <COLOR>${lot.colorId}</COLOR>\r\n    <MINQTY>${lot.quantity}</MINQTY>\r\n  </ITEM>`),
    "</INVENTORY>", ""].join("\r\n");
  return new TextEncoder().encode(xml);
}
