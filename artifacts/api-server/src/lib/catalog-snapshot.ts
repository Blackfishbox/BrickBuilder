import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

interface CatalogDescriptor {
  bytes: number;
  sha256: string;
}

/** Both local preview files and cloud-served production bytes share validation. */
export async function readVerifiedCatalog(source: string | Buffer, descriptor: CatalogDescriptor): Promise<Buffer> {
  const bytes = typeof source === "string" ? await readFile(source) : source;
  if (bytes.length !== descriptor.bytes ||
      createHash("sha256").update(bytes).digest("hex") !== descriptor.sha256) {
    throw new Error("Catalog snapshot integrity check failed");
  }
  return bytes;
}
