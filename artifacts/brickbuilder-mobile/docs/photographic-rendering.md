# Photographic PNG rendering

These changes apply only to photographic PNG exports. The interactive editor,
ordinary PNG, SVG, instruction previews and PDF renderers are unchanged.

## Rendering pipeline

- Export-owned scene copies retain vertex positions, instance transforms, material
  assignments and colors. No automatic part shrinkage or artificial molding gaps
  are introduced. Existing smooth/custom normals are retained; flat imported
  triangle normals are smoothed only across shallow joins.
- Authored Standard/Physical materials retain their maps and physical parameters,
  including metalness, roughness, transmission, IOR, thickness, attenuation,
  emission and coating. Legacy Lambert colors receive the existing ABS/clear-plastic
  interpretation. A Lambert color alone is not evidence of a metallic finish.
- Legacy opaque ABS receives subtle part-stable roughness variation, but no
  diffuse recoloring. Authored PBR maps and transparent surfaces do not receive
  this procedural variation.
- Source textures are never reconfigured or disposed. Export-owned texture copies
  retain color spaces, UV channels and transforms while allowing anisotropic
  filtering up to the device limit, capped at eight.
- A dominant window-like key, weak fill and prefiltered studio environment remain
  directional. The renderer's physical BRDF is used without the former arbitrary
  diffuse-environment attenuation.
- Twenty-four deterministic, centered light-disk/pixel samples are accumulated
  into a half-float linear HDR target. Softbox samples lie perpendicular to the
  light direction. The shadow frustum and bias are fitted to model scale.
- Two HDR color targets are used, not a full-resolution target per sample or a
  third history buffer. Pixel integration also handles antialiasing; redundant
  multisample color/depth buffers are not allocated.
- Screen-space contact visibility affects indirect diffuse light only. It is
  not multiplied over the final photograph or over direct/specular lighting.
  Clear surfaces and the extended table are excluded from the normal/depth pass
  to prevent opaque-window masks and horizon bands.
- After linear accumulation, a neutral, hue-ratio-preserving highlight shoulder
  compresses peaks above 0.8: `peakOut = 1 - 0.04 / (peakIn - 0.6)`.
  Values below that threshold are unchanged. The shoulder is continuous with
  unit slope at the threshold and does not crush near-black parts.
  sRGB encoding is performed once at output. There is no saturation boost,
  sharpening filter, synthetic image grain or lens blur.

## Camera and environment invariants

The export preserves world pose, FOV, zoom, view offset, aspect ratio, clipping
planes and final framing. Subpixel integration operates on a private camera copy;
it does not refit the model or change the selected view.

The complementary defocused backdrop and offline oak maps are retained. Oak is
shown only when the complete model fits the selected view; it fills the foreground
and image width. Close-ups do not automatically zoom out to show a table.

## Limits

This remains a WebGL raster renderer with environment lighting and screen-space
visibility, not path tracing. It does not calculate arbitrary multi-bounce scene
GI, caustics, colored transmissive shadows or reflections of every neighboring
brick. Clear parts do not cast opaque shadow-map silhouettes. Do not describe
these approximations as physically complete transport.

HDR requires `EXT_color_buffer_float`. Unsupported hardware reports the existing
GPU export error rather than silently clipping to an 8-bit accumulation path.
Actual Android GPU memory, thermal behavior and full-resolution performance
require device checks; a software browser render is not Android acceptance.

## Verification

Relevant tests cover material/map fidelity, imported reflected instances, normals,
unmodified dimensions, texture ownership, contact-light isolation, sample
centroids, shadow scales and camera invariants.

Synthetic browser checks additionally exercised metal, rough dielectric, opaque
light/dark colors, clear/tinted surfaces and reflected instancing in full-model,
close-up and portrait views. GPU diagnostic pairs measured:

- HDR radiance 4/0: output approximately 252 sRGB, rather than clipping the inputs
  before averaging.
- Radiance 1/0: approximately 188 sRGB, demonstrating linear-light averaging.
- Constant radiance 0.01: approximately 25 sRGB, retaining low-light detail.

A complete 3840 × 2743 export also finished successfully and retained the camera
state. On the software browser it took approximately 136 seconds; no physical
Android performance claim follows from that measurement.

An equal-sized software-browser comparison used the previous implementation and
the same synthetic scene. Its approximately 16-second prior render and
15-second revised render are only a local sanity check, not a hardware benchmark.
