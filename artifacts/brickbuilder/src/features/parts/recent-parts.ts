import type { LibraryPart } from "./types";

const STORAGE_KEY = "brickbuilder-recent-parts";
const SEARCH_STORAGE_KEY = "brickbuilder-recent-searches";
const PINNED_SEARCH_STORAGE_KEY = "brickbuilder-pinned-searches";
const LIMIT = 10;
const SEARCH_LIMIT = 8;

const normalizeSearch = (query: string) => query.trim().replace(/\s+/g, " ").toLowerCase();

export interface SavedPartSearch {
  query: string;
  category: string;
}

function readSearchList(storageKey: string): SavedPartSearch[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const searches: SavedPartSearch[] = [];
    for (const entry of value) {
      let query: string;
      let category = "";
      if (typeof entry === "string") {
        query = entry;
      } else if (entry && typeof entry === "object" && !Array.isArray(entry) &&
        typeof entry.query === "string" && typeof entry.category === "string") {
        query = entry.query;
        category = entry.category;
      } else {
        continue;
      }
      const normalized = normalizeSearch(query);
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      searches.push({ query, category });
    }
    return storageKey === SEARCH_STORAGE_KEY ? searches.slice(0, SEARCH_LIMIT) : searches;
  } catch {
    return [];
  }
}

function writeSearchList(storageKey: string, searches: SavedPartSearch[]): void {
  try { localStorage.setItem(storageKey, JSON.stringify(searches)); }
  catch { /* A blocked/full preference store must not prevent searching. */ }
}

export function readRecentSearchEntries(): SavedPartSearch[] {
  return readSearchList(SEARCH_STORAGE_KEY);
}

export function readRecentSearches(): string[] {
  return readRecentSearchEntries().map(search => search.query);
}

export function readPinnedSearchEntries(): SavedPartSearch[] {
  return readSearchList(PINNED_SEARCH_STORAGE_KEY);
}

export function readPinnedSearches(): string[] {
  return readPinnedSearchEntries().map(search => search.query);
}

export function rememberRecentSearch(query: string, category?: string): string[] {
  const trimmed = query.trim().replace(/\s+/g, " ");
  if (!trimmed) return readRecentSearches();
  const normalized = normalizeSearch(trimmed);
  const pinned = readPinnedSearchEntries();
  const pinnedMatch = pinned.find(search => normalizeSearch(search.query) === normalized);
  if (pinnedMatch) {
    if (category !== undefined) {
      writeSearchList(PINNED_SEARCH_STORAGE_KEY, pinned.map(search =>
        normalizeSearch(search.query) === normalized ? { ...search, category } : search));
    }
    return readRecentSearches();
  }
  const previous = readRecentSearchEntries().find(search => normalizeSearch(search.query) === normalized);
  const searches = [{ query: trimmed, category: category ?? previous?.category ?? "" },
    ...readRecentSearchEntries().filter(search => normalizeSearch(search.query) !== normalized)]
    .slice(0, SEARCH_LIMIT);
  writeSearchList(SEARCH_STORAGE_KEY, searches);
  return searches.map(search => search.query);
}

export function pinRecentSearch(query: string, category?: string): string[] {
  const trimmed = query.trim().replace(/\s+/g, " ");
  if (!trimmed) return readPinnedSearches();
  const normalized = normalizeSearch(trimmed);
  const recentMatch = readRecentSearchEntries().find(search => normalizeSearch(search.query) === normalized);
  const pinnedMatch = readPinnedSearchEntries().find(search => normalizeSearch(search.query) === normalized);
  const searches = [{ query: trimmed, category: category ?? recentMatch?.category ?? pinnedMatch?.category ?? "" },
    ...readPinnedSearchEntries().filter(search => normalizeSearch(search.query) !== normalized)];
  writeSearchList(PINNED_SEARCH_STORAGE_KEY, searches);
  writeSearchList(SEARCH_STORAGE_KEY, readRecentSearchEntries()
    .filter(search => normalizeSearch(search.query) !== normalized));
  return searches.map(search => search.query);
}

export function unpinRecentSearch(query: string): string[] {
  const normalized = normalizeSearch(query);
  const pinned = readPinnedSearchEntries();
  const pinnedMatch = pinned.find(search => normalizeSearch(search.query) === normalized);
  const searches = pinned.filter(search => normalizeSearch(search.query) !== normalized);
  writeSearchList(PINNED_SEARCH_STORAGE_KEY, searches);
  rememberRecentSearch(query, pinnedMatch?.category);
  return searches.map(search => search.query);
}

export function removeRecentSearch(query: string): string[] {
  const normalized = normalizeSearch(query);
  const searches = readRecentSearchEntries().filter(search => normalizeSearch(search.query) !== normalized);
  writeSearchList(SEARCH_STORAGE_KEY, searches);
  return searches.map(search => search.query);
}

export function removePinnedSearch(query: string): string[] {
  const normalized = normalizeSearch(query);
  const searches = readPinnedSearchEntries().filter(search => normalizeSearch(search.query) !== normalized);
  writeSearchList(PINNED_SEARCH_STORAGE_KEY, searches);
  return searches.map(search => search.query);
}

export function clearRecentSearches(): void {
  try { localStorage.removeItem(SEARCH_STORAGE_KEY); }
  catch { /* A blocked preference store must not prevent searching. */ }
}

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
