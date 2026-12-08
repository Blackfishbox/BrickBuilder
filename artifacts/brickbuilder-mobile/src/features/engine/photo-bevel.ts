import { BufferAttribute, BufferGeometry, Material, Vector3 } from "three";

const STRIDE_BYTES = 12 * Float32Array.BYTES_PER_ELEMENT;
export const PHOTO_BEVEL_BUDGET = 12 * 1024 * 1024;

/**
 * Export-only bevel shading: soften lighting across shared sharp edges without
 * moving vertices, shrinking bricks, or rounding their silhouettes.
 * Distances are normalized by a small part-relative molding radius.
 */
export function addPhotoBevel(geometry: BufferGeometry, budget: number): number {
  const position = geometry.getAttribute("position");
  if (!position || geometry.index || position.count > 60_000 ||
      position.count * STRIDE_BYTES > budget) return 0;
  const edges = new Map<string, { triangle: number; opposite: number }[]>();
  const normals: Vector3[] = [];
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  const pointKey = (i: number) => [position.getX(i), position.getY(i), position.getZ(i)]
    .map(value => Math.round(value * 10_000)).join(",");
  for (let base = 0; base + 2 < position.count; base += 3) {
    a.fromBufferAttribute(position, base);
    b.fromBufferAttribute(position, base + 1);
    c.fromBufferAttribute(position, base + 2);
    normals.push(b.clone().sub(a).cross(c.clone().sub(a)).normalize());
    const keys = [pointKey(base), pointKey(base + 1), pointKey(base + 2)];
    for (let opposite = 0; opposite < 3; opposite++) {
      const ends = [keys[(opposite + 1) % 3], keys[(opposite + 2) % 3]].sort();
      const key = ends.join("|");
      const references = edges.get(key) ?? [];
      references.push({ triangle: base / 3, opposite });
      edges.set(key, references);
    }
  }
  geometry.computeBoundingBox();
  const size = geometry.boundingBox!.getSize(new Vector3());
  const isPlanar = Math.min(size.x, size.y, size.z) <= size.length() * 1e-4;
  // Allocate GPU attributes for sharp shared edges (including ~30 deg slopes),
  // open 3D LDraw boundary/T-junction rims (e.g. hollow brick bottoms), and non-manifold creases.
  // Flat 2D decals/prints remain free of boundary outlines.
  const sharpEntries: {
    references: { triangle: number; opposite: number }[];
    edgeNormal: Vector3 | null;
  }[] = [];
  for (const references of edges.values()) {
    if (references.length === 1) {
      if (!isPlanar) sharpEntries.push({ references, edgeNormal: null });
    } else if (references.length === 2) {
      const dot = normals[references[0].triangle].dot(normals[references[1].triangle]);
      if (dot < 0.82) {
        const edgeNormal = dot > -0.95
          ? normals[references[0].triangle].clone().add(normals[references[1].triangle]).normalize()
          : null;
        sharpEntries.push({ references, edgeNormal });
      }
    } else if (references.length > 2) {
      let hasCrease = false;
      for (let i = 0; i < references.length && !hasCrease; i++) {
        for (let j = i + 1; j < references.length; j++) {
          if (normals[references[i].triangle].dot(normals[references[j].triangle]) < 0.82) {
            hasCrease = true;
            break;
          }
        }
      }
      if (hasCrease) sharpEntries.push({ references, edgeNormal: null });
    }
  }
  if (!sharpEntries.length) return 0;
  const width = Math.max(Math.min(size.x, size.y, size.z) * 0.026, size.length() * 0.0013);
  const distances = new Float32Array(position.count * 3).fill(1_000_000);
  const edgeNormals = [0, 1, 2].map(() => new Float32Array(position.count * 3));
  for (const { references, edgeNormal } of sharpEntries) {
    for (const { triangle, opposite } of references) {
      const base = triangle * 3;
      a.fromBufferAttribute(position, base + opposite);
      b.fromBufferAttribute(position, base + (opposite + 1) % 3);
      c.fromBufferAttribute(position, base + (opposite + 2) % 3);
      const edge = c.clone().sub(b);
      const edgeLength = edge.length();
      if (edgeLength < 1e-12) continue;
      const height = a.clone().sub(b).cross(edge).length() / edgeLength;
      for (let vertex = 0; vertex < 3; vertex++) {
        distances[(base + vertex) * 3 + opposite] = vertex === opposite ? height / width : 0;
        if (edgeNormal) edgeNormal.toArray(edgeNormals[opposite], (base + vertex) * 3);
      }
    }
  }
  geometry.setAttribute("photoEdgeDistance", new BufferAttribute(distances, 3));
  for (let edge = 0; edge < 3; edge++) {
    geometry.setAttribute(`photoEdgeNormal${edge}`, new BufferAttribute(edgeNormals[edge], 3));
  }
  return position.count * STRIDE_BYTES;
}

/** Attach only to materials whose geometry has the matching bevel attributes. */
export function configurePhotoBevel(material: Material): void {
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    const varyings = `
      varying vec3 vPhotoEdgeDistance;
      varying vec3 vPhotoEdgeNormal0;
      varying vec3 vPhotoEdgeNormal1;
      varying vec3 vPhotoEdgeNormal2;
    `;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `
      #include <common>
      attribute vec3 photoEdgeDistance;
      attribute vec3 photoEdgeNormal0;
      attribute vec3 photoEdgeNormal1;
      attribute vec3 photoEdgeNormal2;
      ${varyings}
      vec3 photoNormalToView(vec3 n) {
        if (dot(n, n) < 0.000001) return vec3(0.0);
        #ifdef USE_INSTANCING
          mat3 im = mat3(instanceMatrix);
          n /= vec3(dot(im[0], im[0]), dot(im[1], im[1]), dot(im[2], im[2]));
          n = im * n * (determinant(im) < 0.0 ? -1.0 : 1.0);
        #endif
        #ifdef FLIP_SIDED
          n = -n;
        #endif
        return normalize(normalMatrix * n);
      }
    `).replace("#include <defaultnormal_vertex>", `
      #include <defaultnormal_vertex>
      vPhotoEdgeDistance = photoEdgeDistance;
      vPhotoEdgeNormal0 = photoNormalToView(photoEdgeNormal0);
      vPhotoEdgeNormal1 = photoNormalToView(photoEdgeNormal1);
      vPhotoEdgeNormal2 = photoNormalToView(photoEdgeNormal2);
    `);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `
      #include <common>
      ${varyings}
      vec3 photoBlendEdge(vec3 n, vec3 edgeNormal, float distanceToEdge, float direction) {
        if (distanceToEdge >= 1.0 || dot(edgeNormal, edgeNormal) < 0.000001) return n;
        return normalize(mix(n, normalize(edgeNormal) * direction,
          1.0 - smoothstep(0.0, 1.0, distanceToEdge)));
      }
    `).replace("#include <normal_fragment_begin>", `
      #include <normal_fragment_begin>
      float photoFaceDirection = 1.0;
      #ifdef DOUBLE_SIDED
        photoFaceDirection = faceDirection;
      #endif
      normal = photoBlendEdge(normal, vPhotoEdgeNormal0, vPhotoEdgeDistance.x, photoFaceDirection);
      normal = photoBlendEdge(normal, vPhotoEdgeNormal1, vPhotoEdgeDistance.y, photoFaceDirection);
      normal = photoBlendEdge(normal, vPhotoEdgeNormal2, vPhotoEdgeDistance.z, photoFaceDirection);
      nonPerturbedNormal = normal;
    `).replace("#include <aomap_fragment>", `
      #include <aomap_fragment>
      float photoMinEdge = min(vPhotoEdgeDistance.x, min(vPhotoEdgeDistance.y, vPhotoEdgeDistance.z));
      if (photoMinEdge < 100000.0) {
        float photoEdgeAa = max(fwidth(photoMinEdge), 0.001);
        float photoSeamSpan = max(0.58, photoEdgeAa * 1.45);
        float photoSeamT = smoothstep(0.0, photoSeamSpan, photoMinEdge);
        float photoSeamVis = mix(0.38, 1.0, photoSeamT);
        reflectedLight.directDiffuse *= mix(0.48, 1.0, photoSeamT);
        reflectedLight.directSpecular *= mix(0.65, 1.0, photoSeamT);
        reflectedLight.indirectDiffuse *= photoSeamVis;
        reflectedLight.indirectSpecular *= mix(0.50, 1.0, photoSeamT);
        float photoRimBand = smoothstep(0.25, 0.72, photoMinEdge) * (1.0 - smoothstep(0.82, 1.45, photoMinEdge));
        reflectedLight.indirectSpecular += vec3(0.016) * photoRimBand;
      }
    `);
  };
  material.customProgramCacheKey = () => `${previousKey}:molded-edge-lighting`;
}
