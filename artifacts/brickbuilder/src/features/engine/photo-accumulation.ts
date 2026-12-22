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
export function createPhotoAccumulation(
  renderer: WebGLRenderer,
  width: number,
  height: number,
  samples = PHOTO_SAMPLES,
) {
  if (!renderer.extensions.has("EXT_color_buffer_float")) throw new ViewExportError("gpu");
  const makeTarget = () => new WebGLRenderTarget(width, height, {
    type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter,
    depthBuffer: false,
  });
  const sample = makeTarget();
  sample.depthBuffer = true;
  // The centered subpixel samples already integrate edges. A second MSAA
  // buffer multiplies mobile memory without adding corresponding detail.
  sample.samples = 0;
  const accumulated = makeTarget();
  const material = new ShaderMaterial({
    blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneFactor,
    depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: { current: { value: sample.texture }, weight: { value: 1 / Math.max(1, samples) } },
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
  // Khronos-style neutral highlight shoulder without black offset: preserves
  // low-level detail on black/dark-green bricks while gently desaturating
  // intense specular highlights toward white like a physical camera sensor.
  output.material.fragmentShader = output.material.fragmentShader.replace(
    "gl_FragColor.rgb = NeutralToneMapping( gl_FragColor.rgb );", `
      vec3 photoExposed = max(gl_FragColor.rgb * toneMappingExposure, vec3(0.0));
      const float photoStartCompression = 0.72;
      const float photoDesaturation = 0.18;
      float photoPeak = max(photoExposed.r, max(photoExposed.g, photoExposed.b));
      if (photoPeak > photoStartCompression) {
        float photoD = 1.0 - photoStartCompression;
        float photoNewPeak = 1.0 - (photoD * photoD) / (photoPeak + photoD - photoStartCompression);
        photoExposed *= photoNewPeak / photoPeak;
        float photoG = 1.0 - 1.0 / (photoDesaturation * (photoPeak - photoNewPeak) + 1.0);
        photoExposed = mix(photoExposed, vec3(photoNewPeak), photoG);
      }
      gl_FragColor.rgb = photoExposed;
    `,
  );
  output.renderToScreen = true;
  return {
    sample,
    resize(nextWidth: number, nextHeight: number) {
      sample.setSize(nextWidth, nextHeight);
      accumulated.setSize(nextWidth, nextHeight);
    },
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
