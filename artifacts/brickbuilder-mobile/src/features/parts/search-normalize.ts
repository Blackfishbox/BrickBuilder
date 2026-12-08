/** Normalize dimension spacing consistently for local and catalog-backed searches. */
export function normalizePartSearchText(value: string): string {
  return value.toLocaleLowerCase("de")
    .replaceAll("×", "x")
    .replace(/(\d+)\s*x\s*(\d+)/g, "$1x$2");
}

const germanPartAliases: Record<string, readonly string[]> = {
  stein: ["brick"],
  steine: ["brick"],
  platte: ["plate"],
  platten: ["plate"],
  fliese: ["tile"],
  fliesen: ["tile"],
  schrägstein: ["slope", "wedge", "wing", "arch", "cone"],
  schrägsteine: ["slope", "wedge", "wing", "arch", "cone"],
  dachstein: ["slope"],
  dachsteine: ["slope"],
  technik: ["technic"],
  achse: ["axle"],
  achsen: ["axle"],
  zahnrad: ["gear"],
  zahnräder: ["gear"],
  rad: ["wheel"],
  räder: ["wheel"],
  reifen: ["tyre", "tire"],
  fenster: ["window"],
  tür: ["door"],
  türen: ["door"],
  scharnier: ["hinge"],
  scharniere: ["hinge"],
  noppe: ["stud"],
  noppen: ["stud"],
  verbinder: ["connector", "joiner"],
  stift: ["pin"],
  stifte: ["pin"],
  buchse: ["bush"],
  buchsen: ["bush"],
  klemme: ["clip"],
  klemmen: ["clip"],
  gelenk: ["joint"],
  gelenke: ["joint"],
  schlauch: ["hose"],
  schläuche: ["hose"],
};

const germanColorAliases: Record<string, readonly string[]> = {
  rot: ["red"],
  blau: ["blue"],
  gelb: ["yellow"],
  grün: ["green"],
  schwarz: ["black"],
  weiß: ["white"],
  orange: ["orange"],
  braun: ["brown"],
  grau: ["gray", "grey"],
  pink: ["pink"],
  rosa: ["pink", "rose"],
  lila: ["purple"],
  violett: ["violet", "purple"],
  türkis: ["turquoise", "teal"],
  hellblau: ["light blue", "bright light blue"],
  dunkelblau: ["dark blue"],
  hellgrau: ["light gray", "light grey"],
  dunkelgrau: ["dark gray", "dark grey"],
};

/** Match all query words, allowing a reviewed English equivalent for German terms. */
export function matchesPartSearchText(query: string, text: string): boolean {
  const normalizedText = normalizePartSearchText(text);
  const terms = normalizePartSearchText(query).trim().split(/\s+/).filter(Boolean);
  return terms.every(term => [term, ...(germanPartAliases[term] ?? [])]
    .some(candidate => normalizedText.includes(candidate)));
}

/** Match catalog color names while keeping their displayed English labels unchanged. */
export function matchesCatalogColorSearchText(query: string, text: string): boolean {
  const normalizedText = normalizePartSearchText(text);
  const terms = normalizePartSearchText(query).trim().split(/\s+/).filter(Boolean);
  return terms.every(term => [term, ...(germanColorAliases[term] ?? [])]
    .some(candidate => normalizedText.includes(candidate)));
}
