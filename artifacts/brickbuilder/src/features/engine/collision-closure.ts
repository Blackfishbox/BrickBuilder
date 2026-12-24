import { ShapeUtils, Triangle, Vector2, Vector3 } from "three";

const PLANE_TOLERANCE = 1e-4; // Studs.

/** Close the open rims of one surface component with flat caps, keeping real
 * cavities: rims sharing a plane are triangulated even-odd, so a hollow stud
 * becomes a ring instead of a filled cylinder. Returns null when a rim is not
 * planar; callers must then fall back to a coarser over-estimate.
 */
export function capTriangles(rims: Vector3[][]): Triangle[] | null {
  const planes: { normal: Vector3; offset: number; rims: Vector3[][] }[] = [];
  for (const rim of rims) {
    // Newell's method gives a stable normal for any simple planar polygon.
    const normal = new Vector3();
    rim.forEach((p, i) => {
      const q = rim[(i + 1) % rim.length];
      normal.x += (p.y - q.y) * (p.z + q.z);
      normal.y += (p.z - q.z) * (p.x + q.x);
      normal.z += (p.x - q.x) * (p.y + q.y);
    });
    // A rim without area (a hairline seam) encloses nothing that needs a cap.
    if (normal.length() < 1e-8) continue;
    normal.normalize();
    const offset = normal.dot(rim[0]);
    if (rim.some(p => Math.abs(normal.dot(p) - offset) > PLANE_TOLERANCE)) return null;
    const plane = planes.find(candidate => Math.abs(candidate.normal.dot(normal)) > 1 - 1e-6 &&
      rim.every(p => Math.abs(candidate.normal.dot(p) - candidate.offset) <= PLANE_TOLERANCE));
    if (plane) plane.rims.push(rim);
    else planes.push({ normal, offset, rims: [rim] });
  }
  const caps: Triangle[] = [];
  for (const plane of planes) {
    const u = (Math.abs(plane.normal.x) < 0.8 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0))
      .cross(plane.normal).normalize();
    const v = plane.normal.clone().cross(u);
    const loops = plane.rims.map(rim => {
      const flat = rim.map(p => new Vector2(p.dot(u), p.dot(v)));
      return { rim, flat, area: Math.abs(ShapeUtils.area(flat)) };
    }).sort((a, b) => b.area - a.area);
    const contains = (outer: Vector2[], p: Vector2) => {
      let inside = false;
      for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
        const a = outer[i], b = outer[j];
        if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
      }
      return inside;
    };
    // Larger loops come first, so the last containing loop is the direct parent.
    const nested: { depth: number; holes: number[] }[] = [];
    loops.forEach((loop, i) => {
      let parent = -1;
      // An edge midpoint avoids testing a vertex shared by two touching rims.
      const probe = loop.flat[0].clone().add(loop.flat[1]).multiplyScalar(0.5);
      for (let j = 0; j < i; j++) if (contains(loops[j].flat, probe)) parent = j;
      nested[i] = { depth: parent < 0 ? 0 : nested[parent].depth + 1, holes: [] };
      if (parent >= 0 && nested[i].depth % 2 === 1) nested[parent].holes.push(i);
    });
    loops.forEach((loop, i) => {
      if (nested[i].depth % 2 === 1) return;
      const holes = nested[i].holes.map(hole => loops[hole]);
      const points = [loop, ...holes].flatMap(entry => entry.rim);
      for (const [a, b, c] of ShapeUtils.triangulateShape([...loop.flat], holes.map(hole => [...hole.flat]))) {
        const triangle = new Triangle(points[a], points[b], points[c]);
        if (triangle.getArea() >= 1e-12) caps.push(triangle);
      }
    });
  }
  return caps;
}
