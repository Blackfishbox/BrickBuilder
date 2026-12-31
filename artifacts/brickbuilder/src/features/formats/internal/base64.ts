/** Three bytes become four characters, so only the last piece may be padded. */
const PIECE = 3 * 8192;

export function encodeBase64(bytes: ArrayLike<number>): string {
  let text = "";
  for (let start = 0; start < bytes.length; start += PIECE) {
    const end = Math.min(start + PIECE, bytes.length);
    let piece = "";
    for (let i = start; i < end; i++) piece += String.fromCharCode(bytes[i]);
    text += btoa(piece);
  }
  return text;
}

/** Null if the text is not valid Base64. */
export function decodeBase64(text: string): Uint8Array | null {
  let binary: string;
  try { binary = atob(text); } catch { return null; }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
