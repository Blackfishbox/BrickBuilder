import { candidates } from "@workspace/ldraw-source";
import { declaredPartName } from "./headers";

const BUILDER_RESOURCE_ALIAS = /^p\/bb-[a-f0-9]{8}-(.+?)(?:-\d+)?\.dat$/i;

/** Private folder for the dependencies a Studio archive ships with its parts. */
export const STUDIO_DEPENDENCY_FOLDER = "bbio/";
export const STUDIO_DEPENDENCIES = `parts/${STUDIO_DEPENDENCY_FOLDER}`;

export function isBuilderResourceAlias(path: string): boolean {
  return BUILDER_RESOURCE_ALIAS.test(path);
}

/** Recover standard part identity for source-backed metadata from an aliased file. */
export function resourceAliasReferences(path: string, content: string): string[] {
  if (path.startsWith(STUDIO_DEPENDENCIES)) {
    // Stored under its original library name, only moved aside.
    try { return candidates(path.slice(STUDIO_DEPENDENCIES.length)); } catch { return []; }
  }
  const match = BUILDER_RESOURCE_ALIAS.exec(path);
  if (!match) return [];
  const names = [`${match[1]}.dat`];
  const declared = declaredPartName(content);
  if (declared) names.push(declared);
  return [...new Set(names.flatMap(name => {
    try { return candidates(name); } catch { return []; }
  }))];
}
