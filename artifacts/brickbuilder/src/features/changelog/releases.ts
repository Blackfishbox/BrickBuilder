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

export const RELEASES = mergeReleases(committed, ...Object.values(generated));
