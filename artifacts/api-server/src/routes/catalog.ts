import { resolve } from "node:path";
import { Router } from "express";
import manifest from "../lib/catalog-manifest.json" with { type: "json" };
import { readVerifiedCatalog } from "../lib/catalog-snapshot";
import { approvedSnapshot } from "../lib/ldraw-snapshot";
import { ldrawStorage } from "../lib/ldraw-storage";

const router = Router();
let cached: Promise<Buffer> | undefined;
function loadApprovedSnapshot(): Promise<Buffer> {
  if (process.env.NODE_ENV === "development") {
    // The approved fixture is part of this checkout. Preview must not require
    // the Replit-only Storage sidecar or cloud project discovery.
    const path = resolve(process.cwd(), "../brickbuilder-mobile/snapshots/catalog-" + manifest.sha256 + ".bin");
    return readVerifiedCatalog(path, manifest);
  }
  return ldrawStorage.bucket(approvedSnapshot.bucket).file(manifest.object).download()
    .then(([bytes]) => readVerifiedCatalog(bytes, manifest));
}
// Preserve the old public endpoint for existing web clients and release inputs.
router.get(["/catalog/snapshot/:sha256/catalog.bin", "/catalog/snapshot/:sha256"], async (req, res) => {
  if (req.params.sha256 !== manifest.sha256) { res.status(404).end(); return; }
  try {
    cached ??= loadApprovedSnapshot().catch(error => { cached = undefined; throw error; });
    const bytes = await cached;
    res.set({ "Content-Type": "application/octet-stream", "Content-Length": String(bytes.length),
      "Cache-Control": "public, max-age=31536000, immutable, no-transform", "X-Content-Type-Options": "nosniff" });
    res.send(bytes);
  } catch (error) {
    req.log.error({ err: error }, "Approved catalog snapshot unavailable");
    res.status(503).json({ error: "Katalog-Snapshot ist derzeit nicht verfügbar." });
  }
});
export default router;
