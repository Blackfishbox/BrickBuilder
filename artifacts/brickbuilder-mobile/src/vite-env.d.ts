/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

declare module "virtual:brickbuilder/package-fallbacks" {
  const packageFallbacks: Record<string, () => Promise<string>>;
  export default packageFallbacks;
}
