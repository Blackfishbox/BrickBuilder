import { Group, Mesh, MeshLambertMaterial, ShaderMaterial } from "three";
import { STUDIO_DARK_PART_LIFT } from "../engine/lighting";
import { setWideLineResolution } from "../engine/wide-lines";

export const DARK_EDGE_LUMINANCE_THRESHOLD = 0.26;

function linearToSrgb(channel: number): number {
  const value = Math.max(0, channel);
  return value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
}

export function hasDarkPartEdgeColor(color: { r: number; g: number; b: number }): boolean {
  const luminance = 0.2126 * linearToSrgb(color.r) +
    0.7152 * linearToSrgb(color.g) +
    0.0722 * linearToSrgb(color.b);
  return luminance < DARK_EDGE_LUMINANCE_THRESHOLD;
}

/** Contrast edges: white on dark plastics, dark on the remaining colors. */
export function configureStudioPartLighting(root: Group, enabled = true): void {
  root.traverse(object => {
    if (!(object instanceof Mesh)) return;
    for (const candidate of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!(candidate instanceof MeshLambertMaterial) || candidate.userData.studioDarkPartLift) continue;
      candidate.userData.studioDarkPartLift = true;
      const studioDarkPartLiftEnabled = { value: enabled };
      candidate.userData.studioDarkPartLiftEnabled = studioDarkPartLiftEnabled;
      const compile = candidate.onBeforeCompile;
      candidate.onBeforeCompile = (shader, renderer) => {
        compile.call(candidate, shader, renderer);
        shader.uniforms.studioDarkPartLiftEnabled = studioDarkPartLiftEnabled;
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <common>", "#include <common>\nuniform bool studioDarkPartLiftEnabled;",
        ).replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          float studioPartLuminance = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
          if (studioDarkPartLiftEnabled && studioPartLuminance > 0.0 &&
              studioPartLuminance < ${STUDIO_DARK_PART_LIFT.maximumLinearLuminance}) {
            diffuseColor.rgb *= ${STUDIO_DARK_PART_LIFT.gain};
          }`,
        );
      };
      const cacheKey = candidate.customProgramCacheKey.bind(candidate);
      candidate.customProgramCacheKey = () => `${cacheKey()}|studio-dark-part-lift-v1`;
      candidate.needsUpdate = true;
    }
  });
}

export function setStudioPartLighting(root: Group, enabled: boolean): void {
  root.traverse(object => {
    if (!(object instanceof Mesh)) return;
    for (const candidate of Array.isArray(object.material) ? object.material : [object.material]) {
      const uniform = candidate.userData.studioDarkPartLiftEnabled as { value: boolean } | undefined;
      if (uniform) uniform.value = enabled;
    }
  });
}

export function configureStudioEdges(root: Group, width: number, height: number, enabled = true): void {
  root.traverse(object => {
    if (!(object instanceof Mesh) || !object.userData.isWideEdgeMesh ||
      !(object.material instanceof ShaderMaterial)) return;
    const material = object.material;
    if (!material.uniforms.pdfStudioEdges) {
      material.uniforms.pdfStudioEdges = { value: false };
      material.fragmentShader = "uniform bool pdfStudioEdges;\n" + material.fragmentShader.replace(
        "#include <colorspace_fragment>",
        `if (pdfStudioEdges) {
          vec3 edgeColorSrgb = mix(
            1.055 * pow(max(baseColor, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055,
            12.92 * baseColor,
            lessThanEqual(baseColor, vec3(0.0031308))
          );
          float luminance = dot(edgeColorSrgb, vec3(0.2126, 0.7152, 0.0722));
          gl_FragColor.rgb = luminance < ${DARK_EDGE_LUMINANCE_THRESHOLD} ? vec3(1.0) : vec3(0.002);
        }
        #include <colorspace_fragment>`,
      );
      material.needsUpdate = true;
    }
    material.uniforms.pdfStudioEdges.value = enabled;
    if (enabled) {
      material.uniforms.lineWidth.value = Math.max(1, width / 500);
      material.uniforms.blackLineWidth.value = 0;
      setWideLineResolution(material, width, height);
    }
  });
}
