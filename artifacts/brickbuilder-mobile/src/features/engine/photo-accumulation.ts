import {
  AddEquation, Color, CustomBlending, HalfFloatType, LinearFilter, OneFactor,
  ShaderMaterial, WebGLRenderTarget, type WebGLRenderer,
} from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ViewExportError } from "./view-export-job";
import { PHOTO_SAMPLES } from "./photo-sampling";

/**
 * Average radiance on the GPU before tone mapping or sRGB encoding. RGBA16F
 * supports blending without EXT_float_blend (which is needed only for RGBA32F).
 * Two targets avoid a third full-size HDR history buffer on Android.
 */
export function createPhotoAccumulation(renderer: WebGLRenderer, width: number, height: number) {
  if (!renderer.extensions.has("EXT_color_buffer_float")) throw new ViewExportError("gpu");
  const makeTarget = () => new WebGLRenderTarget(width, height, {
    type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter,
    depthBuffer: false,
  });
  const sample = makeTarget();
  sample.depthBuffer = true;
  // The 24 centered subpixel samples already integrate edges. A second MSAA
  // buffer multiplies mobile memory without adding corresponding detail.
  sample.samples = 0;
  const accumulated = makeTarget();
  const material = new ShaderMaterial({
    blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneFactor,
    depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: { current: { value: sample.texture }, weight: { value: 1 / PHOTO_SAMPLES } },
    vertexShader: `varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `uniform sampler2D current;
      uniform float weight;
      varying vec2 vUv;
      void main() {
        vec3 currentLight = texture2D(current, vUv).rgb;
        gl_FragColor = vec4(currentLight * weight, 1.0);
      }`,
  });
  const quad = new FullScreenQuad(material);
  const materialColor = new Color();
  const output = new OutputPass();
  // Use the neutral highlight shoulder without its black offset. Near-black
  // catalog colors must retain their low-level detail rather than being crushed.
  output.material.fragmentShader = output.material.fragmentShader.replace(
    "gl_FragColor.rgb = NeutralToneMapping( gl_FragColor.rgb );", `
      vec3 photoExposed = gl_FragColor.rgb * toneMappingExposure;
      float photoPeak = max(photoExposed.r, max(photoExposed.g, photoExposed.b));
      if (photoPeak > 0.8) {
        float photoShoulder = 1.0 - 0.04 / (photoPeak - 0.6);
        photoExposed *= photoShoulder / photoPeak;
      }
      gl_FragColor.rgb = photoExposed;
    `,
  );
  output.renderToScreen = true;
  return {
    sample,
    add(index: number) {
      renderer.setRenderTarget(accumulated);
      const autoClear = renderer.autoClear;
      const alpha = renderer.getClearAlpha();
      const color = renderer.getClearColor(materialColor);
      try {
        renderer.autoClear = false;
        if (index === 0) {
          renderer.setClearColor(0, 0);
          renderer.clear();
        }
        quad.render(renderer);
      } finally {
        renderer.autoClear = autoClear;
        renderer.setClearColor(color, alpha);
      }
    },
    finish() {
      output.render(renderer, null as never, accumulated, 0, false);
      renderer.setRenderTarget(null);
    },
    dispose() {
      sample.dispose(); accumulated.dispose();
      material.dispose(); quad.dispose(); output.dispose();
    },
  };
}
