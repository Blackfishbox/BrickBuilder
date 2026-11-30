import type { LibraryPart } from "./types";

const STORAGE_KEY = "brickbuilder-recent-parts";
const LIMIT = 10;

export function readRecentParts(): LibraryPart[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    return value.filter((part): part is LibraryPart => {
      if (!part || typeof part !== "object" ||
        !["id", "packageId", "ldrawId", "file", "name", "category"].every(key => typeof part[key] === "string") ||
        !Array.isArray(part.keywords) || !part.keywords.every((word: unknown) => typeof word === "string")) return false;
      if (seen.has(part.ldrawId)) return false;
      seen.add(part.ldrawId);
      return true;
    }).slice(0, LIMIT);
  } catch {
    return [];
  }
}

export function rememberRecentPart(part: LibraryPart): LibraryPart[] {
  // Store only lightweight catalog metadata, never geometry or image bytes.
  const { id, packageId, ldrawId, file, name, category, keywords, brickLinkId } = part;
  const recent = [{ id, packageId, ldrawId, file, name, category, keywords, brickLinkId },
    ...readRecentParts().filter(previous => previous.ldrawId !== ldrawId)].slice(0, LIMIT);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(recent)); }
  catch { /* A blocked/full preference store must not prevent part placement. */ }
  return recent;
}
