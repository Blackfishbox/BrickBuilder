/** Identity of the code at `url` including everything it imports. The name of a
 * bundled file contains a hash of both, so derived data that is stored with it is
 * never used again after an app update that changes the code or its data.
 * Undefined where that hash is missing. */
export function codeBuild(url: string | undefined): string | undefined {
  return url && /\/([^/?#]+-[\w-]{8}\.js)(?:[?#]|$)/.exec(url)?.[1];
}
