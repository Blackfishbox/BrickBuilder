import { Matrix4 } from "three";
import type { ImportedModel } from "../formats/types";
import { compilePart } from "../engine/ldraw-geometry";
import { studioGeometryOriginOffset } from "../engine/studio-geometry-origin";
import { affine, describeConnections, transformConnector } from "./description";
import type { Connector } from "./types";

const localConnectorCaches = new WeakMap<ImportedModel["resources"], Map<string, Connector[]>>();

/** Source descriptions stay in LDraw coordinates. Apply only a conversion
 * actually performed on this model's geometry, before the occurrence matrix.
 * Missing meshes must not suppress independently available connector evidence.
 * Both snapping and selectable rotation pivots must use this local frame.
 */
export function localConnections(model: ImportedModel | undefined, reference: string): Connector[] {
  if (!model) return describeConnections(reference).connectors;
  const cache = localConnectorCaches.get(model.resources) ?? new Map<string, Connector[]>();
  localConnectorCaches.set(model.resources, cache);
  const cached = cache.get(reference); if (cached) return cached;
  let connectors = describeConnections(reference, model).connectors;
  if (model.format === "io" && connectors.length) {
    let offset: ReturnType<typeof studioGeometryOriginOffset>;
    try { offset = studioGeometryOriginOffset(compilePart(model, reference, "16")); }
    catch {
      // No successful render conversion exists when geometry is unavailable.
      // Keep source-backed connectors in their original local frame.
    }
    if (offset) {
      const translation = affine(new Matrix4().makeTranslation(...offset));
      connectors = connectors.map(c => transformConnector(c, translation)).filter((c): c is Connector => !!c);
    }
  }
  cache.set(reference, connectors);
  return connectors;
}
