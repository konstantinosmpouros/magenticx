/**
 * Writes `src/features/agents/lib/iconCatalog.ts`: every Lucide icon the
 * installed lucide-react can load, with the words the agent builder's icon
 * picker searches on and the picker groups it belongs to.
 *
 * Why a generated file: lucide-react ships the icons but not their metadata.
 * The tags ("money" for `banknote`), the deprecated alias names ("bar-chart-3"
 * for `chart-column`) and the categories live only in the lucide repo's
 * `icons/<name>.json`, so they are read from a checkout of the tag matching the
 * installed version and baked into a module the picker loads on demand.
 *
 * Run it again after bumping lucide-react:
 *
 *   curl -L -o lucide.tgz https://codeload.github.com/lucide-icons/lucide/tar.gz/refs/tags/<version>
 *   tar -xzf lucide.tgz --wildcards '*\/icons/*.json'
 *   node scripts/lucide-icon-catalog.mjs <extracted>/lucide-<version>
 *   npx prettier --write src/features/agents/lib/iconCatalog.ts
 *
 * It fails when the checkout's icons and lucide-react's `dynamicIconImports`
 * disagree, so a catalog never lists an icon the app cannot load.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const checkout = process.argv[2];
if (!checkout) {
  throw new Error("Usage: node scripts/lucide-icon-catalog.mjs <lucide repo checkout>");
}

const lucidePackage = JSON.parse(
  readFileSync(path.join(root, "node_modules/lucide-react/package.json"), "utf8"),
);
const dynamicImports = readFileSync(
  path.join(root, "node_modules/lucide-react/dynamicIconImports.js"),
  "utf8",
);
const loadable = new Set([...dynamicImports.matchAll(/^\s*"([a-z0-9-]+)":/gm)].map((m) => m[1]));

/**
 * The picker's groups, in chip order; an icon's mask has bit `i` set for
 * `GROUPS[i]`. A group is the union of some Lucide categories, plus the icons
 * whose name or tags match `words`, plus a hand-picked `names` list — Lucide has
 * no "education" or "faith" category, so those two are mostly words and names.
 * Keep the ids in step with `ICON_GROUPS` in `iconSearch.ts`.
 */
const GROUPS = [
  { id: "people", categories: ["people", "account", "accessibility", "emoji"] },
  { id: "work", categories: ["buildings", "files", "charts", "time", "tools"] },
  {
    id: "education",
    categories: [],
    words:
      /\b(school|education\w*|learn\w*|graduat\w*|student|teach\w*|lesson|study|university|college|classroom|homework|academ\w*|alphabet|dictionary)\b/,
    names: /^(book|notebook|notepad|library|graduation|school|university|backpack|presentation|pencil|ruler|calculator|lightbulb|spell-check|languages|whole-word|sigma|pi$|atom)/,
  },
  { id: "science", categories: ["science", "maths"] },
  { id: "health", categories: ["medical", "sports"] },
  { id: "commerce", categories: ["shopping", "money", "currency"] },
  { id: "communication", categories: ["communication", "mail", "social", "notifications"] },
  { id: "travel", categories: ["travel", "transportation", "maps", "navigation"] },
  {
    id: "nature",
    categories: ["nature", "animals", "weather", "seasons", "sustainability", "food-beverage"],
  },
  { id: "tech", categories: ["development", "devices", "connectivity", "security"] },
  {
    id: "faith",
    categories: [],
    words: /\b(church|temple|religion|faith|prayer|worship|museum|archaeology|heritage)\b/,
    names: new RegExp(
      "^(" +
        [
          "church", "cross", "scroll", "scroll-text", "landmark", "castle", "crown", "flame",
          "flame-kindling", "heart", "heart-handshake", "hand-heart", "hand-helping", "sun",
          "sunrise", "star", "sparkles", "bell", "bell-ring", "amphora", "drama", "globe",
          "earth", "languages", "flag", "feather", "gem", "key", "lamp", "fish", "anchor",
          "infinity", "shield", "music", "egg", "cake", "gift", "hourglass", "wheat", "grape",
          "wine", "tent", "book-open", "book-heart", "users", "baby", "mountain-snow",
          "tree-pine", "sprout", "quote",
        ].join("|") +
        ")$",
    ),
  },
  { id: "arts", categories: ["design", "photography", "multimedia", "gaming", "text"] },
];

const iconsDir = path.join(checkout, "icons");
const files = readdirSync(iconsDir).filter((file) => file.endsWith(".json"));
const names = new Set(files.map((file) => file.slice(0, -".json".length)));

const missing = [...loadable].filter((name) => !names.has(name));
const extra = [...names].filter((name) => !loadable.has(name));
if (missing.length || extra.length) {
  throw new Error(
    `The checkout does not match lucide-react ${lucidePackage.version}: ` +
      `${missing.length} icons without metadata (${missing.slice(0, 5).join(", ")}), ` +
      `${extra.length} the package cannot load (${extra.slice(0, 5).join(", ")}).`,
  );
}

const entries = [...names].sort().map((name) => {
  const meta = JSON.parse(readFileSync(path.join(iconsDir, `${name}.json`), "utf8"));
  const tags = (meta.tags ?? []).map((tag) => String(tag).toLowerCase());
  const categories = meta.categories ?? [];
  const aliases = (meta.aliases ?? []).map((alias) => (typeof alias === "string" ? alias : alias.name));
  const haystack = [name, ...tags].join(" ");
  let mask = 0;
  GROUPS.forEach((group, bit) => {
    const inGroup =
      group.categories.some((category) => categories.includes(category)) ||
      (group.words ? group.words.test(haystack) : false) ||
      (group.names ? group.names.test(name) : false);
    if (inGroup) mask |= 1 << bit;
  });
  // The words a search matches beyond the name: tags, the old names it went
  // by, and its categories — de-duplicated, hyphens read as spaces.
  const words = [...new Set([...tags, ...aliases, ...categories].map((w) => w.replace(/-/g, " ")))]
    .filter((word) => word && !name.replace(/-/g, " ").includes(word))
    .join(" ");
  return [name, words, mask];
});

const body = entries.map((entry) => `  ${JSON.stringify(entry)},`).join("\n");
const out = `/**
 * Every Lucide icon an agent can wear, for the builder's icon picker:
 * \`[name, search words, group mask]\`. GENERATED by
 * \`scripts/lucide-icon-catalog.mjs\` from the lucide ${lucidePackage.version} metadata (tags,
 * deprecated aliases, categories) — do not edit by hand; regenerate after a
 * lucide-react bump. Loaded on demand by \`useIconCatalog\`, so it never joins the
 * first download.
 */
import type { IconCatalogEntry } from "./iconSearch";

export const ICON_CATALOG_LUCIDE_VERSION = "${lucidePackage.version}";

export const ICON_CATALOG: readonly IconCatalogEntry[] = [
${body}
];
`;
writeFileSync(path.join(root, "src/features/agents/lib/iconCatalog.ts"), out, { encoding: "utf8" });
console.log(`Wrote ${entries.length} icons (lucide ${lucidePackage.version}).`);
