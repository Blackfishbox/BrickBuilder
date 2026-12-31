/**
 * Header lines of LDraw files. Imported files are untrusted: in all of these
 * expressions neighbouring repetitions never accept the same character, so a
 * crafted file with long runs of blanks cannot make them slow. For the same
 * reason the searches in a whole text use `[ \t]`, because `\s` also accepts
 * line breaks.
 */

/** Start of a section in one line; the name still needs trimming. */
export const FILE_LINE = /^0\s+FILE\s+(\S.*)$/i;

/** Names of all sections in the order of the text. */
export function fileNames(text: string): string[] {
  return [...text.matchAll(/^0[ \t]+FILE[ \t]+(\S.*)$/gim)].map(match => match[1].trim());
}

export function authorOf(text: string): string | undefined {
  return /^[ \t]*0[ \t]+Author:(.*)$/im.exec(text)?.[1].trim() || undefined;
}

/** The first `0 Name:` that is a part file. */
export function declaredPartName(text: string): string | undefined {
  for (const match of text.matchAll(/^[ \t]*0[ \t]+Name:(.*)$/gim)) {
    const name = match[1].trim();
    if (name.length > 4 && name.toLowerCase().endsWith(".dat")) return name;
  }
  return undefined;
}

export const isCustomBrick = (text: string): boolean => /^[ \t]*0[ \t]+CustomBrick[ \t]*$/im.test(text);

/** The certified winding of a mesh, if the file states one. */
export function certifiedWinding(text: string): "CCW" | "CW" | undefined {
  return /^[ \t]*0 BFC CERTIFY (CCW|CW)\b/im.exec(text)?.[1].toUpperCase() as "CCW" | "CW" | undefined;
}
