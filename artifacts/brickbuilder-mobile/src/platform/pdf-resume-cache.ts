import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";

const ROOT = "instruction-pdf-resume";
const CHUNK = 128 * 1024;
const leases = new Map<string, symbol>();

/** Closing a panel must not let an older save delete a newer export's cache. */
export async function withPdfResumeLease<T>(
  id: string, operation: (token: symbol) => Promise<T>, busyMessage: string, token = Symbol(),
): Promise<T> {
  const previous = leases.get(id);
  if (previous && previous !== token) throw new Error(busyMessage);
  if (!previous) leases.set(id, token);
  try { return await operation(token); }
  finally { if (!previous && leases.get(id) === token) leases.delete(id); }
}
const missing = (error: unknown) => {
  const value = error as { code?: string; message?: string };
  return value?.code === "OS-PLUG-FILE-0008" ||
    /does not exist|not found|no such file|ENOENT/i.test(value?.message ?? "");
};

export const supportsPdfResume = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";

/** Hash large source strings separately instead of making another huge JSON copy. */
async function canonical(value: unknown): Promise<unknown> {
  if (typeof value === "string" && value.length > 32_768) return { stringHash: await pdfCacheHash(value) };
  if (value instanceof Set) return Promise.all([...value].sort().map(canonical));
  if (Array.isArray(value)) return Promise.all(value.map(canonical));
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) result[key] = await canonical(item);
    }
    return result;
  }
  return value;
}

export async function pdfCacheHash(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const hash = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function pdfCacheKey(value: unknown): Promise<string> {
  return pdfCacheHash(JSON.stringify(await canonical(value)));
}

/** A bounded-memory content identity for the original ZIP's numeric byte array. */
export async function pdfSourceBytesKey(bytes: readonly number[]): Promise<string> {
  const hashes: string[] = [];
  const chunk = new Uint8Array(CHUNK);
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    const count = Math.min(CHUNK, bytes.length - offset);
    for (let index = 0; index < count; index++) chunk[index] = bytes[offset + index]!;
    hashes.push(await pdfCacheHash(chunk.subarray(0, count)));
  }
  return pdfCacheKey({ length: bytes.length, hashes });
}

async function entries(path: string): Promise<string[]> {
  try { return (await Filesystem.readdir({ path, directory: Directory.Data })).files.map(file => file.name); }
  catch (error) { if (missing(error)) return []; throw error; }
}

async function modelPath(id: string): Promise<string> {
  return `${ROOT}/${await pdfCacheHash(id)}`;
}

/** App-private Data, not Android's evictable Cache directory. Never uploaded. */
export async function hasPdfResumeCache(id: string): Promise<boolean> {
  if (!supportsPdfResume()) return false;
  const root = await modelPath(id);
  for (const variant of await entries(root)) {
    if (!/^[a-f0-9]{64}$/.test(variant)) continue;
    if ((await entries(`${root}/${variant}`)).some(name => /^(?:image-[a-f0-9]{64}|page-\d+-\d+)\.json$/.test(name))) return true;
  }
  return false;
}

export async function clearPdfResumeCache(id: string): Promise<void> {
  try { await Filesystem.rmdir({ path: await modelPath(id), directory: Directory.Data, recursive: true }); }
  catch (error) { if (!missing(error)) throw error; }
}

/** A record becomes reusable only after its complete temporary file was renamed. */
async function atomicWrite(path: string, text: string): Promise<void> {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    let offset = 0;
    do {
      let end = Math.min(offset + CHUNK, text.length);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
      const options = { path: temporary, data: text.slice(offset, end), directory: Directory.Data, encoding: Encoding.UTF8 };
      if (!offset) await Filesystem.writeFile({ ...options, recursive: true });
      else await Filesystem.appendFile(options);
      offset = end;
    } while (offset < text.length);
    await Filesystem.rename({ from: temporary, to: path, directory: Directory.Data });
  } catch (error) {
    try { await Filesystem.deleteFile({ path: temporary, directory: Directory.Data }); } catch { /* Preserve the write failure. */ }
    throw error;
  }
}

export interface PdfResumeCache {
  readonly completed: number;
  image(key: unknown, render: () => Promise<string>): Promise<string>;
  checkpoint(done: number, total: number): Promise<void>;
}

export async function openPdfResumeCache(id: string, fingerprint: unknown, signal: AbortSignal): Promise<PdfResumeCache> {
  const path = `${await modelPath(id)}/${await pdfCacheKey({ format: 1, fingerprint })}`;
  signal.throwIfAborted();
  const records = await entries(path);
  let completed = 0;
  for (const record of records) {
    if (record.endsWith(".tmp")) {
      await Filesystem.deleteFile({ path: `${path}/${record}`, directory: Directory.Data });
      continue;
    }
    const match = /^page-(\d+)-(\d+)\.json$/.exec(record);
    if (match) completed = Math.max(completed, Number(match[1]));
  }
  const inFlight = new Map<string, Promise<string>>();
  return {
    get completed() { return completed; },
    async image(key, render) {
      signal.throwIfAborted();
      const file = `${path}/image-${await pdfCacheKey(key)}.json`;
      const pending = inFlight.get(file);
      if (pending) return pending;
      const work = (async () => {
      let text: string | undefined;
      try {
        const result = await Filesystem.readFile({ path: file, directory: Directory.Data, encoding: Encoding.UTF8 });
        if (typeof result.data !== "string") throw new Error("PDF cache is not UTF-8 data");
        text = result.data;
      } catch (error) { if (!missing(error)) throw error; }
      if (text !== undefined) {
        try {
          const record = JSON.parse(text) as { version?: number; image?: unknown };
          if (record.version === 1 && typeof record.image === "string" && /^data:image\//.test(record.image)) {
            signal.throwIfAborted();
            return record.image;
          }
        } catch (error) { signal.throwIfAborted(); }
        // An invalid record is not a completed page asset.
        await Filesystem.deleteFile({ path: file, directory: Directory.Data });
      }
      const image = await render();
      signal.throwIfAborted();
      if (!/^data:image\//.test(image)) throw new Error("Invalid PDF render cache image");
      await atomicWrite(file, JSON.stringify({ version: 1, image }));
      signal.throwIfAborted();
      return image;
      })();
      inFlight.set(file, work);
      try { return await work; }
      finally { inFlight.delete(file); }
    },
    async checkpoint(done, total) {
      signal.throwIfAborted();
      if (done <= completed) return;
      await atomicWrite(`${path}/page-${done}-${total}.json`, JSON.stringify({ done, total }));
      completed = done;
    },
  };
}
