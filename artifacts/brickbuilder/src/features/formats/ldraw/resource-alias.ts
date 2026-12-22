import { candidates } from "@workspace/ldraw-source";

const BUILDER_RESOURCE_ALIAS = /^p\/bb-[a-f0-9]{8}-(.+?)(?:-\d+)?\.dat$/i;

export function isBuilderResourceAlias(path: string): boolean {
  return BUILDER_RESOURCE_ALIAS.test(path);
}

/** Recover standard part identity for source-backed metadata from an aliased file. */
export function resourceAliasReferences(path: string, content: string): string[] {
  const match = BUILDER_RESOURCE_ALIAS.exec(path);
  if (!match) return [];
  const names = [`${match[1]}.dat`];
  const declared = content.match(/^\s*0\s+Name:\s*(.+?\.dat)\s*$/mi)?.[1]?.trim();
  if (declared) names.push(declared);
  return [...new Set(names.flatMap(name => {
    try { return candidates(name); } catch { return []; }
  }))];
}
