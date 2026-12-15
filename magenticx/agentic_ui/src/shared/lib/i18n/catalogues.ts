/**
 * Where the translation files are, found by convention so a new namespace
 * needs no registration (plan 54):
 *
 *   src/shared/locales/<lng>.json           → namespace "common"
 *   src/app/locales/<lng>.json              → namespace "app"
 *   src/features/<feature>/locales/<lng>.json → namespace "<feature>"
 *
 * Every file is its own lazy chunk (hashed, same-origin, cached immutably), so
 * nothing here adds to the first download beyond this index.
 */

type CatalogueModule = { default: Record<string, unknown> };

// Root-relative glob: resolved from the Vite root (the agentic_ui package), the
// same in the build and in vitest.
const LOADERS = import.meta.glob<CatalogueModule>("/src/**/locales/*.json");

const CATALOGUE_PATH = /\/src\/(?:features\/([^/]+)|(shared)|(app))\/locales\/([A-Za-z-]+)\.json$/;

/** The (namespace, language) a catalogue path stands for, or null for a path outside the convention. */
export function catalogueOf(path: string): { ns: string; lng: string } | null {
  const match = CATALOGUE_PATH.exec(path);
  if (!match) return null;
  const [, feature, shared, app, lng] = match;
  const ns = feature ?? (shared ? "common" : app ? "app" : null);
  return ns ? { ns, lng } : null;
}

const INDEX = new Map<string, () => Promise<CatalogueModule>>();
for (const [path, load] of Object.entries(LOADERS)) {
  const found = catalogueOf(path);
  if (found) INDEX.set(`${found.lng}/${found.ns}`, load);
}

/** Every namespace that has at least one catalogue, sorted. */
export const NAMESPACES: readonly string[] = [
  ...new Set([...INDEX.keys()].map((key) => key.slice(key.indexOf("/") + 1))),
].sort();

/** One catalogue's strings; `{}` when that language has no file for the namespace (English fills in). */
export async function loadCatalogue(lng: string, ns: string): Promise<Record<string, unknown>> {
  const load = INDEX.get(`${lng}/${ns}`);
  if (!load) return {};
  return (await load()).default;
}
