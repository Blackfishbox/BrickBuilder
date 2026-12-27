import type { MutableRefObject } from "react";
import { WebGLRenderer } from "three";
import type { GraphicsProfile } from "./builder-canvas-utils";
import { createViewportRenderer } from "./builder-canvas-renderer";
import { nextGraphicsProfile } from "./builder-canvas-utils";

interface CanvasRendererLike {
  domElement: HTMLCanvasElement;
  setSize(width: number, height: number, updateStyle?: boolean): void;
}

interface CanvasRendererControllerOptions<SoftwareRenderer extends CanvasRendererLike> {
  host: HTMLElement;
  rendererRef: MutableRefObject<WebGLRenderer | SoftwareRenderer | null>;
  rendererProfileRef: MutableRefObject<GraphicsProfile>;
  replaceRendererRef: MutableRefObject<((profile: GraphicsProfile) => void) | null>;
  buildControllerRef: MutableRefObject<AbortController | null>;
  cancelActiveGesture(): void;
  createSoftwareRenderer(): SoftwareRenderer;
  fallbackAriaLabel(): string;
  setGraphicsProfile(profile: GraphicsProfile): void;
  setRendererVersion(update: (version: number) => number): void;
}

export function createCanvasRendererController<SoftwareRenderer extends CanvasRendererLike>({
  host,
  rendererRef,
  rendererProfileRef,
  replaceRendererRef,
  buildControllerRef,
  cancelActiveGesture,
  createSoftwareRenderer,
  fallbackAriaLabel,
  setGraphicsProfile,
  setRendererVersion,
}: CanvasRendererControllerOptions<SoftwareRenderer>) {
  let failedRenderer: WebGLRenderer | null = null;

  const recover = (renderer: WebGLRenderer) => {
    if (rendererRef.current !== renderer || failedRenderer === renderer) return;
    failedRenderer = renderer;
    cancelActiveGesture();
    buildControllerRef.current?.abort();
    setGraphicsProfile(nextGraphicsProfile(rendererProfileRef.current));
  };

  const contextLost = (event: Event) => {
    const renderer = rendererRef.current;
    if (!(renderer instanceof WebGLRenderer) || event.target !== renderer.domElement) return;
    event.preventDefault();
    recover(renderer);
  };

  const removeRenderer = () => {
    const renderer = rendererRef.current;
    rendererRef.current = null;
    if (!renderer) return;
    renderer.domElement.removeEventListener("webglcontextlost", contextLost);
    if (renderer instanceof WebGLRenderer) {
      renderer.dispose();
      renderer.forceContextLoss();
    }
    renderer.domElement.remove();
  };

  const replaceRenderer = (profile: GraphicsProfile) => {
    removeRenderer();
    failedRenderer = null;
    let activeProfile = profile;
    let renderer: WebGLRenderer | SoftwareRenderer | null = createViewportRenderer(profile);
    if (!renderer && profile === "standard") {
      activeProfile = "legacy";
      renderer = createViewportRenderer(activeProfile);
    }
    if (!renderer) {
      activeProfile = "software";
      renderer = createSoftwareRenderer();
    }
    rendererProfileRef.current = activeProfile;
    const canvas = renderer.domElement;
    canvas.className = "builder-webgl-canvas";
    canvas.setAttribute("data-renderer", renderer instanceof WebGLRenderer ? "webgl" : "canvas-fallback");
    if (!(renderer instanceof WebGLRenderer)) canvas.style.visibility = "hidden";
    if (renderer instanceof WebGLRenderer) canvas.dataset.webglProfile = activeProfile;
    canvas.setAttribute("aria-label", renderer instanceof WebGLRenderer
      ? "Interactive 3D brick building area" : fallbackAriaLabel());
    canvas.setAttribute("role", "application");
    // Both renderers draw the mirrored world; pointer math and overlays use a
    // reflected camera projection instead, so only the pixels are flipped here.
    canvas.style.transform = "scaleX(-1)";
    canvas.style.touchAction = "none";
    canvas.style.userSelect = "none";
    if (renderer instanceof WebGLRenderer) canvas.addEventListener("webglcontextlost", contextLost);
    const { width, height } = host.getBoundingClientRect();
    if (width > 0 && height > 0) {
      if (renderer instanceof WebGLRenderer) renderer.setSize(width, height, false);
      else renderer.setSize(width, height);
    }
    host.prepend(canvas);
    rendererRef.current = renderer;
    setRendererVersion(version => version + 1);
  };

  replaceRendererRef.current = replaceRenderer;

  return {
    replaceRenderer,
    removeRenderer,
    recover,
    isFailedRenderer: (renderer: WebGLRenderer | null) => failedRenderer === renderer,
  };
}
