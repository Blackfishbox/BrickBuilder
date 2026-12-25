import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const connectionsDirectory = path.dirname(new URL("./engine.ts", import.meta.url).pathname);
const sourceDirectory = path.resolve(connectionsDirectory, "../..");
const lowLevelConnectionModules = [
  "description.ts",
  "local-connections.ts",
  "profiles.ts",
  "dataset.ts",
  "hierarchy-equivalence.ts",
  "reviewed-standard.ts",
];

function resolveSourceModule(fromFile: string, specifier: string): string | undefined {
  const isSourceAlias = specifier.startsWith("@/");
  if (!specifier.startsWith(".") && !isSourceAlias) return undefined;

  const base = isSourceAlias
    ? path.resolve(sourceDirectory, specifier.slice(2))
    : path.resolve(path.dirname(fromFile), specifier);
  const sourceBase = /\.(?:[cm]?js)$/.test(base) ? base.replace(/\.(?:[cm]?js)$/, "") : base;
  const candidates = [
    base,
    `${sourceBase}.ts`,
    `${sourceBase}.tsx`,
    `${sourceBase}.mts`,
    `${sourceBase}.cts`,
    path.join(sourceBase, "index.ts"),
    path.join(sourceBase, "index.tsx"),
  ];
  return candidates.find(candidate =>
    candidate.startsWith(`${sourceDirectory}${path.sep}`) &&
    existsSync(candidate) &&
    !candidate.endsWith(".test.ts") &&
    !candidate.endsWith(".test.tsx"),
  );
}

function runtimeModuleSpecifiers(filePath: string): string[] {
  const source = readFileSync(filePath, "utf8");
  const specifiers: string[] = [];
  const declaration = /^\s*(import|export)\s+(?:(type)\s+)?([\s\S]*?\s+from\s*)?["']([^"']+)["']/gm;
  for (const match of source.matchAll(declaration)) {
    const [, , typeOnly, clause = "", specifier] = match;
    if (typeOnly) continue;

    const clauseBody = clause.replace(/\s+from\s*$/, "").trim();
    const namedImports = clause.match(/\{([^}]*)\}/)?.[1];
    const onlyTypeSpecifiers = namedImports !== undefined &&
      namedImports.split(",").every(item => /^\s*type\b/.test(item));
    if (onlyTypeSpecifiers && /^\{[^}]*\}$/.test(clauseBody)) continue;
    specifiers.push(specifier);
  }
  return specifiers;
}

function moduleSpecifiers(source: string): string[] {
  const declaration = /^\s*(?:import|export)\s+(?:(?:type)\s+)?([\s\S]*?\s+from\s*)?["']([^"']+)["']/gm;
  return [...source.matchAll(declaration)].map(match => match[2]);
}

function higherLevelEngineDependencies(filePath: string): string[] {
  const source = readFileSync(filePath, "utf8");
  return moduleSpecifiers(source).flatMap(specifier => {
    const dependency = resolveSourceModule(filePath, specifier);
    if (!dependency) return [];

    const relative = path.relative(connectionsDirectory, dependency);
    const fileName = path.basename(relative);
    return (fileName === "engine.ts" || /^engine-(?!spatial\.)/.test(fileName))
      ? [relative]
      : [];
  });
}

function findImportCycles(entryPoint: string): string[][] {
  const visited = new Set<string>();
  const activePath: string[] = [];
  const activeIndexes = new Map<string, number>();
  const cycles: string[][] = [];

  const visit = (filePath: string) => {
    const normalizedPath = path.resolve(filePath);
    const activeIndex = activeIndexes.get(normalizedPath);
    if (activeIndex !== undefined) {
      const cycle = [...activePath.slice(activeIndex), normalizedPath];
      if (cycle.some(modulePath =>
        modulePath.startsWith(`${connectionsDirectory}${path.sep}`))) cycles.push(cycle);
      return;
    }
    if (visited.has(normalizedPath)) return;

    activeIndexes.set(normalizedPath, activePath.length);
    activePath.push(normalizedPath);
    for (const specifier of runtimeModuleSpecifiers(normalizedPath)) {
      const dependency = resolveSourceModule(normalizedPath, specifier);
      if (dependency) visit(dependency);
    }
    activePath.pop();
    activeIndexes.delete(normalizedPath);
    visited.add(normalizedPath);
  };

  visit(entryPoint);
  return cycles;
}

function displayCycle(cycle: string[]): string {
  return cycle.map(filePath => path.relative(sourceDirectory, filePath)).join(" -> ");
}

describe("connection engine module dependencies", () => {
  it("keeps the spatial index independent of higher-level engine modules", () => {
    const spatialModule = path.join(connectionsDirectory, "engine-spatial.ts");
    const dependencies = higherLevelEngineDependencies(spatialModule);
    const diagnostic = dependencies.length
      ? `engine-spatial.ts must not import higher-level connection engine modules:\n${dependencies.join("\n")}`
      : "engine-spatial.ts has no imports from higher-level connection engine modules";

    expect(dependencies, diagnostic).toEqual([]);
  });

  it("keeps low-level connection modules independent of higher-level engine modules", () => {
    const dependencies = lowLevelConnectionModules.flatMap(source => {
      const helperPath = path.join(connectionsDirectory, source);
      return higherLevelEngineDependencies(helperPath)
        .map(dependency => `${source} -> ${dependency}`);
    });
    const diagnostic = dependencies.length
      ? `Low-level connection modules must not import higher-level connection engine modules:\n${dependencies.join("\n")}`
      : "Low-level connection modules have no imports from higher-level connection engine modules";

    expect(dependencies, diagnostic).toEqual([]);
  });

  it("has no circular runtime imports from its public entry point", () => {
    const cycles = findImportCycles(path.join(connectionsDirectory, "engine.ts"));
    const diagnostic = cycles.length
      ? `Circular connection-engine imports found:\n${cycles.map(displayCycle).join("\n")}`
      : "No circular connection-engine imports";

    expect(cycles, diagnostic).toEqual([]);
  });
});
