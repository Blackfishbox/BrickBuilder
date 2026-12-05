import {
  BackSide, Color, Mesh, MeshBasicMaterial, PlaneGeometry, PMREMGenerator,
  Scene, ShaderMaterial, SphereGeometry, SRGBColorSpace, Vector3,
  type WebGLRenderer,
} from "three";

export interface PhotoEnvironmentOptions {
  backdropHue: number;
  keyDirection: Vector3;
  fillDirection: Vector3;
  showTable: boolean;
}

/**
 * Scene-consistent HDR studio dome for PMREM reflections and indirect light.
 * Aligns specular softbox reflections with the actual key/fill lights and adds
 * warm oak bounce from below when the tabletop is visible.
 */
export function createPhotoEnvironment(
  renderer: WebGLRenderer,
  options: PhotoEnvironmentOptions,
) {
  const envScene = new Scene();
  const disposables: { dispose: () => void }[] = [];
  const pmrem = new PMREMGenerator(renderer);

  const skyTop = new Color().setHSL(options.backdropHue, 0.24, 0.54, SRGBColorSpace);
  const skyHorizon = new Color().setHSL((options.backdropHue + 0.04) % 1, 0.18, 0.68, SRGBColorSpace);
  // Warm oak bounce when staged on the tabletop; calm neutral bounce in close-ups.
  const groundColor = options.showTable
    ? new Color(0x8c6846)
    : new Color().setHSL(options.backdropHue, 0.12, 0.34, SRGBColorSpace);

  const domeGeometry = new SphereGeometry(40, 32, 20);
  const domeMaterial = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      skyTop: { value: skyTop },
      skyHorizon: { value: skyHorizon },
      groundColor: { value: groundColor },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 skyTop;
      uniform vec3 skyHorizon;
      uniform vec3 groundColor;
      varying vec3 vWorldDir;
      void main() {
        float y = clamp(vWorldDir.y, -1.0, 1.0);
        vec3 upper = mix(skyHorizon, skyTop, pow(max(y, 0.0), 0.65));
        vec3 lower = mix(skyHorizon * 0.72, groundColor, pow(max(-y, 0.0), 0.55));
        vec3 color = y >= 0.0 ? upper : lower;
        gl_FragColor = vec4(color * 0.85, 1.0);
      }
    `,
  });
  disposables.push(domeGeometry, domeMaterial);
  envScene.add(new Mesh(domeGeometry, domeMaterial));

  const addSoftbox = (
    direction: Vector3,
    width: number,
    height: number,
    colorHex: number,
    intensity: number,
  ) => {
    const dir = direction.clone().normalize();
    const geometry = new PlaneGeometry(width, height);
    const material = new ShaderMaterial({
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        panelColor: { value: new Color(colorHex).multiplyScalar(intensity) },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 panelColor;
        varying vec2 vUv;
        void main() {
          vec2 d = abs(vUv - 0.5) * 2.0;
          float edge = smoothstep(1.0, 0.62, max(d.x, d.y));
          float falloff = mix(0.68, 1.0, 1.0 - dot(d, d) * 0.25);
          gl_FragColor = vec4(panelColor * edge * falloff, 1.0);
        }
      `,
    });
    const panel = new Mesh(geometry, material);
    panel.position.copy(dir).multiplyScalar(18);
    panel.lookAt(0, 0, 0);
    disposables.push(geometry, material);
    envScene.add(panel);
  };

  // Primary window-like softbox aligned with the key directional light.
  addSoftbox(options.keyDirection, 11, 8.5, 0xfff3e4, 4.2);
  // Subtle cool fill panel on the opposite side for curved-surface reflection gradients.
  addSoftbox(options.fillDirection, 13, 9, 0xd4e6ff, 1.05);
  // Overhead diffused strip gives studs and beveled top edges crisp photographic highlights.
  addSoftbox(new Vector3(0.08, 1, 0.12), 14, 7, 0xf4f7ff, 0.85);
  // Subtle dark negative-fill card opposite the key/fill axis deepens dielectric Fresnel contrast.
  const negFillDir = options.keyDirection.clone().negate();
  negFillDir.y = Math.max(-0.15, Math.min(0.25, negFillDir.y));
  if (negFillDir.lengthSq() > 1e-4) {
    const negGeo = new PlaneGeometry(10, 9);
    const negMat = new MeshBasicMaterial({ color: 0x090b0f, toneMapped: false });
    const negPanel = new Mesh(negGeo, negMat);
    negPanel.position.copy(negFillDir.normalize()).multiplyScalar(17);
    negPanel.lookAt(0, 0, 0);
    disposables.push(negGeo, negMat);
    envScene.add(negPanel);
  }

  // Zero pre-blur preserves sharp reflections for chrome/glass while PMREM mips
  // naturally soften reflections for rougher plastic, rubber and wood.
  const target = pmrem.fromScene(envScene, 0.0);
  for (const item of disposables) item.dispose();
  pmrem.dispose();
  return target;
}
