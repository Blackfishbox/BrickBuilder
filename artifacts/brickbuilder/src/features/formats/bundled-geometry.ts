let paths: Promise<ReadonlySet<string>> | undefined;

/** Paths of all files in the bundled geometry package, each with its complete dependencies. */
export function bundledGeometryPaths(): Promise<ReadonlySet<string>> {
  return paths ??= import("./bundled-geometry-files.json").then(({ default: list }) => new Set(
    Object.entries(list.folders).flatMap(([folder, names]) => names.split(" ").map(name => `${folder}/${name}.dat`)),
  )).catch(error => { paths = undefined; throw error; });
}
