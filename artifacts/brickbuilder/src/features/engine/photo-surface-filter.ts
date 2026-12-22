import type { MeshPhysicalMaterial } from "three";

/**
 * Filter the normal-map specular lobe in shading space, not the finished image.
 * Three already accounts for geometric normals; add only the excess variance
 * of the final perturbed normal to avoid counting curved geometry twice.
 */
export function configurePhotoSurfaceFilter(material: MeshPhysicalMaterial): void {
  const previous = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace("#include <lights_physical_fragment>", `
      vec3 photoDx = dFdx(normal), photoDy = dFdy(normal);
      vec3 photoBaseDx = dFdx(nonPerturbedNormal), photoBaseDy = dFdy(nonPerturbedNormal);
      float photoVariance = max(0.0, 0.5 * (
        dot(photoDx, photoDx) + dot(photoDy, photoDy) -
        dot(photoBaseDx, photoBaseDx) - dot(photoBaseDy, photoBaseDy)));
      // Bound the filter so a silhouette cannot produce a broad artificial highlight.
      float photoKernel = min(0.02, 2.0 * photoVariance);
      roughnessFactor = pow(min(1.0, pow(roughnessFactor, 4.0) + photoKernel), 0.25);
      #include <lights_physical_fragment>
    `);
  };
  material.customProgramCacheKey = () => `${key}:normal-variance-filter`;
}
