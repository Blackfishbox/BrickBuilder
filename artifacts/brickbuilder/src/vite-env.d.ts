/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

declare module "virtual:brickbuilder/package-fallbacks" {
  const packageFallbacks: Record<string, () => Promise<string>>;
  export default packageFallbacks;
}

declare module "virtual:brickbuilder/catalog-fallback" {
  const loadCatalogFallback: () => Promise<string>;
  export default loadCatalogFallback;
}

declare module "virtual:brickbuilder/geometry-fallback" {
  const loadGeometryFallback: () => Promise<string>;
  export default loadGeometryFallback;
}
