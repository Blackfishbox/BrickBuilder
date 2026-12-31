import { Matrix4, Vector3 } from "three";
import type { ImportedModel } from "../formats/types";
import { compilePart } from "../engine/ldraw-geometry";
import { studioGeometryFrame, studioGeometryOriginOffset } from "../engine/studio-geometry-origin";
import { isPerpendicularCap, sampleFlexCurve } from "../flex/geometry";
import type { FlexSpec } from "../flex/types";
import { affine, describeConnections, transformConnector } from "./description";
import type { Connector } from "./types";

const localConnectorCaches = new WeakMap<ImportedModel["resources"], Map<string, Connector[]>>();

function flexEndpointConnectors(reference: string, spec: FlexSpec): Connector[] {
  const pts = sampleFlexCurve(spec, 6);
  if (pts.length < 2) return [];
  const startPerp = Boolean(spec.startCaps?.some(cap => isPerpendicularCap(cap, spec.profile)));
  const endPerp = Boolean(spec.endCaps?.some(cap => isPerpendicularCap(cap, spec.profile)));
  const startDir = startPerp
    ? (spec.startTangent ? new Vector3(...spec.startTangent) : new Vector3(0, -1, 0))
    : (spec.startTangent ? new Vector3(...spec.startTangent) : pts[1].clone().sub(pts[0]));
  const endDir = endPerp
    ? (spec.endTangent ? new Vector3(...spec.endTangent) : new Vector3(0, -1, 0))
    : (spec.endTangent ? new Vector3(...spec.endTangent) : pts[pts.length - 2].clone().sub(pts[pts.length - 1]));

  const endpoints: Array<{ id: string; origin: Vector3; inward: Vector3 }> = [
    { id: "start", origin: pts[0], inward: startDir },
    { id: "end", origin: pts[pts.length - 1], inward: endDir },
  ];

  const connectors: Connector[] = [];
  for (const ep of endpoints) {
    // In LDraw SNAP_CYL, a connector extends from y = 0 to y = -length along -Y of its frame.
    // Setting +Y = -inward makes the socket extend along +inward (into the hose end cap)
    // and mate flush with a stud whose -Y also points along +inward.
    const yAxis = ep.inward.lengthSq() > 1e-6
      ? ep.inward.clone().normalize().negate()
      : new Vector3(0, 1, 0);
    const ref = Math.abs(yAxis.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1);
    const zAxis = new Vector3().crossVectors(ref, yAxis).normalize();
    const xAxis = new Vector3().crossVectors(yAxis, zAxis).normalize();
    const frame = affine(new Matrix4().makeBasis(xAxis, yAxis, zAxis).setPosition(ep.origin));

    // Support both standard 6-LDU stud sockets and 4-LDU bar/pin sockets on flexible hose ends.
    for (const [suffix, radius, length] of [["stud", 6, 4], ["bar", 4, 8]] as const) {
      connectors.push({
        id: `${reference}:flex-${ep.id}-${suffix}`,
        clearId: `flex-${ep.id}-${suffix}`,
        family: "cylinder",
        gender: "F",
        group: "",
        frame,
        scale: "none",
        mirror: "cor",
        centered: false,
        slide: false,
        caps: "none",
        sections: [{ shape: "R", radius, length }],
        length,
        sequence: [],
        radius,
        bounding: "",
        match: "",
        placement: "",
        evidence: { path: reference, line: 1, sha256: "" },
      });
    }
  }
  return connectors;
}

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
  // Printed minifigure parts can ship as one flat mesh; a print keeps the shape.
  const printed = /^(?:parts\/)?(?:bl_)?(973|3626[abc]?|3818|3819|3820)p[a-z0-9]+\.dat$/i.exec(reference);
  if (!connectors.length && printed) connectors = describeConnections(`${printed[1]}.dat`, model).connectors;
  const flexInstance = model.instances.find(inst => inst.reference === reference && inst.flex);
  if (flexInstance?.flex) {
    connectors = [...connectors, ...flexEndpointConnectors(reference, flexInstance.flex)];
  }
  if (model.format === "io" && connectors.length) {
    let offset: ReturnType<typeof studioGeometryOriginOffset>;
    let frame: ReturnType<typeof studioGeometryFrame>;
    try {
      const surfaces = compilePart(model, reference, "16");
      offset = studioGeometryOriginOffset(surfaces); frame = studioGeometryFrame(surfaces);
    }
    catch {
      // No successful render conversion exists when geometry is unavailable.
      // Keep source-backed connectors in their original local frame.
    }
    if (offset) {
      const translation = affine(new Matrix4().makeTranslation(...offset));
      connectors = connectors.map(c => transformConnector(c, translation)).filter((c): c is Connector => !!c);
    }
    if (frame) {
      const conversion = frame;
      connectors = connectors.map(c => transformConnector(c, conversion)).filter((c): c is Connector => !!c);
    }
  }
  cache.set(reference, connectors);
  return connectors;
}
