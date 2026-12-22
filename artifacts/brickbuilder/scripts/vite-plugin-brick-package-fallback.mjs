import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const packageCatalog = JSON.parse(readFileSync(
  new URL("../src/features/parts/catalog.json", import.meta.url),
  "utf8",
));
const catalogManifest = JSON.parse(readFileSync(
  new URL("../src/features/catalog/manifest.json", import.meta.url),
  "utf8",
));
const geometryManifest = JSON.parse(readFileSync(
  new URL("../src/features/formats/geometry-manifest.json", import.meta.url),
  "utf8",
));
const bundledPackages = packageCatalog.filter(pkg => pkg.bundled);
const fallbackMapId = "virtual:brickbuilder/package-fallbacks";
const fallbackPackagePrefix = "virtual:brickbuilder/package-fallback/";
const fallbackMapResolvedId = `\0${fallbackMapId}`;
const catalogFallbackId = "virtual:brickbuilder/catalog-fallback";
const catalogFallbackDataId = "virtual:brickbuilder/catalog-fallback-data";
const catalogFallbackResolvedId = `\0${catalogFallbackId}`;
const catalogFallbackDataResolvedId = `\0${catalogFallbackDataId}`;
const geometryFallbackId = "virtual:brickbuilder/geometry-fallback";
const geometryFallbackDataId = "virtual:brickbuilder/geometry-fallback-data";
const geometryFallbackResolvedId = `\0${geometryFallbackId}`;
const geometryFallbackDataResolvedId = `\0${geometryFallbackDataId}`;

export default function brickPackageFallbackPlugin() {
  return {
    name: "brickbuilder-package-fallback",
    resolveId(id) {
      if (id === fallbackMapId) return fallbackMapResolvedId;
      if (id === catalogFallbackId) return catalogFallbackResolvedId;
      if (id === catalogFallbackDataId) return catalogFallbackDataResolvedId;
      if (id === geometryFallbackId) return geometryFallbackResolvedId;
      if (id === geometryFallbackDataId) return geometryFallbackDataResolvedId;
      if (id.startsWith(fallbackPackagePrefix) &&
          bundledPackages.some(pkg => pkg.id === id.slice(fallbackPackagePrefix.length))) {
        return `\0${id}`;
      }
      return null;
    },
    load(id) {
      if (id === fallbackMapResolvedId) {
        const loaders = bundledPackages.map(pkg =>
          `${JSON.stringify(pkg.id)}: () => import(${JSON.stringify(`${fallbackPackagePrefix}${pkg.id}`)}).then(module => module.default)`,
        );
        return `export default { ${loaders.join(",")} };`;
      }
      if (id === catalogFallbackResolvedId) {
        return `export default () => import(${JSON.stringify(catalogFallbackDataId)}).then(module => module.default);`;
      }
      if (id === catalogFallbackDataResolvedId) {
        const snapshotPath = fileURLToPath(new URL(`../snapshots/catalog-${catalogManifest.sha256}.bin`, import.meta.url));
        return `export default ${JSON.stringify(readFileSync(snapshotPath).toString("base64"))};`;
      }
      if (id === geometryFallbackResolvedId) {
        return `export default () => import(${JSON.stringify(geometryFallbackDataId)}).then(module => module.default);`;
      }
      if (id === geometryFallbackDataResolvedId) {
        const snapshotPath = fileURLToPath(new URL(`../public/${geometryManifest.url}`, import.meta.url));
        return `export default ${JSON.stringify(readFileSync(snapshotPath).toString("base64"))};`;
      }
      if (!id.startsWith(`\0${fallbackPackagePrefix}`)) return null;
      const packageId = id.slice(`\0${fallbackPackagePrefix}`.length);
      const manifest = bundledPackages.find(pkg => pkg.id === packageId);
      if (!manifest) return null;
      const packagePath = fileURLToPath(new URL(`../public/${manifest.url}`, import.meta.url));
      const packageBase64 = readFileSync(packagePath).toString("base64");
      return `export default ${JSON.stringify(packageBase64)};`;
    },
  };
}
