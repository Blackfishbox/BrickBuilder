import type { LibraryPart } from "./types";

const STORAGE_KEY = "brickbuilder-favorite-parts";
const LIMIT = 100;
const REQUIRED_FIELDS = ["id", "packageId", "ldrawId", "file", "name", "category"] as const;

function isText(value: unknown, maxLength = 512): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength;
}

function parsePart(value: unknown): LibraryPart | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const part = value as Record<string, unknown>;
  if (!REQUIRED_FIELDS.every(field => isText(part[field], field === "ldrawId" ? 128 : 512)) ||
    !Array.isArray(part.keywords) || part.keywords.length > 100 ||
    !part.keywords.every(keyword => typeof keyword === "string" && keyword.length <= 200) ||
    (part.brickLinkId !== undefined && !isText(part.brickLinkId, 128))) return null;

  return {
    id: part.id as string,
    packageId: part.packageId as string,
    ldrawId: part.ldrawId as string,
    file: part.file as string,
    name: part.name as string,
    category: part.category as string,
    keywords: [...part.keywords] as string[],
    ...(typeof part.brickLinkId === "string" ? { brickLinkId: part.brickLinkId } : {}),
  };
}

export function readFavoriteParts(): LibraryPart[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(saved)) return [];
    const seen = new Set<string>();
    const favorites: LibraryPart[] = [];
    for (const value of saved) {
      const part = parsePart(value);
      if (!part || seen.has(part.ldrawId)) continue;
      seen.add(part.ldrawId);
      favorites.push(part);
      if (favorites.length === LIMIT) break;
    }
    return favorites;
  } catch {
    return [];
  }
}

function writeFavoriteParts(parts: LibraryPart[]): LibraryPart[] {
  const validated = parts.map(parsePart).filter((part): part is LibraryPart => part !== null).slice(0, LIMIT);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(validated));
  } catch {
    // Favorites are optional; a blocked or full preference store must not block the library.
  }
  return validated;
}

export function addFavoritePart(part: LibraryPart): LibraryPart[] {
  const { id, packageId, ldrawId, file, name, category, keywords, brickLinkId } = part;
  const favorite = parsePart({ id, packageId, ldrawId, file, name, category, keywords, brickLinkId });
  if (!favorite) return readFavoriteParts();
  return writeFavoriteParts([
    ...readFavoriteParts().filter(previous => previous.ldrawId !== favorite.ldrawId),
    favorite,
  ]);
}

export function removeFavoritePart(ldrawId: string): LibraryPart[] {
  return writeFavoriteParts(readFavoriteParts().filter(part => part.ldrawId !== ldrawId));
}
