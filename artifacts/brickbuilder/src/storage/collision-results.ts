import { codeBuild } from "@/platform/code-build";
import { builderDatabase, type CollisionResultsRecord } from "./database";

export type StoredCollisionResults = Omit<CollisionResultsRecord, "projectId" | "build">;

/** Identity of the checking code including its connection data, which its worker contains. */
export function collisionBuild(
  url = typeof self === "undefined" ? undefined : self.location?.href,
): string | undefined {
  return codeBuild(url);
}

export async function loadCollisionResults(projectId: string, build: string): Promise<StoredCollisionResults | undefined> {
  try {
    const record = await builderDatabase.collisionResults.get(projectId);
    return record?.build === build ? record : undefined;
  } catch (error) {
    console.warn("Collision results could not be loaded.", error);
    return undefined;
  }
}

export async function saveCollisionResults(projectId: string, build: string, results: StoredCollisionResults): Promise<void> {
  try {
    await builderDatabase.transaction("rw", builderDatabase.projects, builderDatabase.collisionResults, async () => {
      // Never leave results behind for a project deleted in the meantime.
      if (!await builderDatabase.projects.where(":id").equals(projectId).count()) return;
      await builderDatabase.collisionResults.put({ ...results, projectId, build });
    });
  } catch (error) {
    console.warn("Collision results could not be saved.", error);
  }
}
