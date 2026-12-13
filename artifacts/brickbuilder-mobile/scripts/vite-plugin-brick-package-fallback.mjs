import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const packageCatalog = JSON.parse(readFileSync(
  new URL("../src/features/parts/catalog.json", import.meta.url),
  "utf8",
));
const bundledPackages = packageCatalog.filter(pkg => pkg.bundled);
const fallbackMapId = "virtual:brickbuilder/package-fallbacks";
const fallbackPackagePrefix = "virtual:brickbuilder/package-fallback/";
const fallbackMapResolvedId = `\0${fallbackMapId}`;

export default function brickPackageFallbackPlugin() {
  return {
    name: "brickbuilder-package-fallback",
    resolveId(id) {
      if (id === fallbackMapId) return fallbackMapResolvedId;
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
