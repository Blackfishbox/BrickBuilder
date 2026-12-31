import { unzlibSync } from "fflate";

const BASE64_PIECE = 4 * 64 * 1024;
const QUOTE = 34, COMMA = 44, CLOSE = 125;
const text = new TextDecoder();

function decodePiece(encoded: string, start: number): Uint8Array<ArrayBuffer> {
  const binary = atob(encoded.slice(start, start + BASE64_PIECE));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function join(pieces: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let offset = 0;
  for (const piece of pieces) { result.set(piece, offset); offset += piece.length; }
  return result;
}

function unpack(encoded: string): Uint8Array {
  const pieces: Uint8Array[] = [];
  for (let start = 0; start < encoded.length; start += BASE64_PIECE) pieces.push(decodePiece(encoded, start));
  return unzlibSync(join(pieces));
}

/** The browser decompresses outside of the main thread. */
async function unpackInBackground(encoded: string): Promise<Uint8Array> {
  let start = 0;
  const packed = new ReadableStream<BufferSource>({
    pull(controller) {
      if (start >= encoded.length) { controller.close(); return; }
      controller.enqueue(decodePiece(encoded, start));
      start += BASE64_PIECE;
    },
  });
  const reader = packed.pipeThrough(new DecompressionStream("deflate")).getReader();
  const pieces: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return join(pieces);
    pieces.push(value);
  }
}

/**
 * A large JSON object `{"key":{…},"key":{…}}` that is never parsed as a whole.
 * Its keys are plain ASCII in ascending order, so a record is found by a binary
 * search in the bytes. Parsing everything took five times the memory.
 */
export class RecordTable<T> {
  private bytes: Uint8Array | undefined;
  private preparing: Promise<void> | undefined;
  private readonly known = new Map<string, T | undefined>();

  constructor(private readonly encoded: string) {}

  /** Optional: without it, the first access decompresses the data by itself. */
  prepare(): Promise<void> {
    if (this.bytes || typeof DecompressionStream === "undefined") return Promise.resolve();
    return this.preparing ??= unpackInBackground(this.encoded)
      .then(bytes => { this.bytes ??= bytes; })
      .finally(() => { this.preparing = undefined; });
  }

  /** Frees the memory; a later access decompresses the data again. */
  release(): void {
    this.bytes = undefined;
    this.known.clear();
  }

  get(key: string): T | undefined {
    if (this.known.has(key)) return this.known.get(key);
    const record = this.find(key);
    this.known.set(key, record);
    return record;
  }

  /** Every record, for checks of the whole data set. */
  all(): Record<string, T> {
    return JSON.parse(text.decode(this.data()));
  }

  private data(): Uint8Array {
    return this.bytes ??= unpack(this.encoded);
  }

  private find(key: string): T | undefined {
    const bytes = this.data();
    // Offsets of the quote before a key. `low` never lies behind the wanted record.
    let low = 1, high = bytes.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      const start = this.recordAt(bytes, middle, low);
      const order = this.compare(bytes, start + 1, key);
      if (order === 0) return this.read(bytes, start + key.length + 3);
      if (order > 0) high = start;
      else {
        const next = this.nextRecord(bytes, Math.max(middle, start));
        if (next >= high) return undefined;
        low = next;
      }
    }
    return undefined;
  }

  /** Start of the record that contains the offset. */
  private recordAt(bytes: Uint8Array, offset: number, low: number): number {
    for (let i = offset; i > low; i--) if (this.startsRecord(bytes, i)) return i;
    return low;
  }

  private nextRecord(bytes: Uint8Array, offset: number): number {
    for (let i = offset + 1; i < bytes.length; i++) if (this.startsRecord(bytes, i)) return i;
    return bytes.length;
  }

  // Quotes inside of a text are escaped, so this sequence only occurs between records.
  private startsRecord(bytes: Uint8Array, offset: number): boolean {
    return bytes[offset] === QUOTE && bytes[offset - 1] === COMMA && bytes[offset - 2] === CLOSE;
  }

  /** Negative if the key at the offset comes before the wanted one. */
  private compare(bytes: Uint8Array, offset: number, key: string): number {
    for (let i = 0; ; i++) {
      const byte = bytes[offset + i];
      if (byte === QUOTE) return i === key.length ? 0 : -1;
      if (i === key.length) return 1;
      const difference = byte - key.charCodeAt(i);
      if (difference) return difference;
    }
  }

  private read(bytes: Uint8Array, start: number): T {
    const next = this.nextRecord(bytes, start);
    const end = next === bytes.length ? bytes.length - 1 : next - 1;
    return JSON.parse(text.decode(bytes.subarray(start, end)));
  }
}
