import committed from './changelog.json';

export interface Release {
  version: string;
  versionCode: number;
  /** Time of publication. */
  date: string;
  de: string[];
  en: string[];
}

// Written for each build by scripts/android/changelog.mjs; missing during development.
const generated = import.meta.glob<Release[]>('./changelog.generated.json', { eager: true, import: 'default' });

/** Every release once, newest first. Later lists replace entries of earlier ones. */
export function mergeReleases(...lists: Release[][]): Release[] {
  return [...new Map(lists.flat().map(release => [release.versionCode, release])).values()]
    .sort((left, right) => right.versionCode - left.versionCode);
}

/** One entry per day with its highest version and the changes of all versions of that day, newest first. */
export function releasesByDay(releases: Release[], dayOf: (date: Date) => string): Release[] {
  const days = new Map<string, Release>();
  for (const release of mergeReleases(releases)) {
    const day = dayOf(new Date(release.date)), newest = days.get(day);
    days.set(day, newest ? {
      ...newest, de: [...new Set([...newest.de, ...release.de])], en: [...new Set([...newest.en, ...release.en])],
    } : release);
  }
  return [...days.values()];
}

export const RELEASES = mergeReleases(committed, ...Object.values(generated));
