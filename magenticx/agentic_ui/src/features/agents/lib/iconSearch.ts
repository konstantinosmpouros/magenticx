/**
 * The agent icon picker's model: the groups its chips filter by and the search
 * over the generated Lucide catalog (`iconCatalog.ts`). Pure, so the picker's
 * filtering is tested without rendering it.
 */

/** One catalog row: `[kebab name, search words, group mask]`. */
export type IconCatalogEntry = readonly [name: string, words: string, groups: number];

type IconGroupId =
  | "people"
  | "work"
  | "education"
  | "science"
  | "health"
  | "commerce"
  | "communication"
  | "travel"
  | "nature"
  | "tech"
  | "faith"
  | "arts";

/** `labelKey` is the chip's `agents` catalogue key, resolved where it is drawn. */
export type IconGroup = { id: IconGroupId; labelKey: `icons.groups.${IconGroupId}` };

/**
 * The chips, in order; bit `i` of an entry's mask is `ICON_GROUPS[i]`. The ids
 * match the `GROUPS` list in `scripts/lucide-icon-catalog.mjs`, which decides
 * which icons fall in each.
 */
export const ICON_GROUPS: readonly IconGroup[] = [
  { id: "people", labelKey: "icons.groups.people" },
  { id: "work", labelKey: "icons.groups.work" },
  { id: "education", labelKey: "icons.groups.education" },
  { id: "science", labelKey: "icons.groups.science" },
  { id: "health", labelKey: "icons.groups.health" },
  { id: "commerce", labelKey: "icons.groups.commerce" },
  { id: "communication", labelKey: "icons.groups.communication" },
  { id: "travel", labelKey: "icons.groups.travel" },
  { id: "nature", labelKey: "icons.groups.nature" },
  { id: "tech", labelKey: "icons.groups.tech" },
  { id: "faith", labelKey: "icons.groups.faith" },
  { id: "arts", labelKey: "icons.groups.arts" },
];

const groupBit = (id: string): number => {
  const index = ICON_GROUPS.findIndex((group) => group.id === id);
  return index < 0 ? 0 : 1 << index;
};

/** `brain-circuit` → "Brain circuit": how a name is read out and shown. */
export const iconLabel = (name: string): string => {
  const words = name.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * The icons matching `query` within `group` (`null` for all), best first.
 *
 * Every word of the query must appear in the icon's name or its words (tags,
 * old names, categories), so "money" finds `banknote` and "chart bar" finds
 * `chart-column`. Ranked: the exact name, then names starting with the query,
 * then names containing it, then the rest by tag; ties keep the catalog's
 * alphabetical order. An empty query lists the group alphabetically.
 */
export function searchIcons(
  catalog: readonly IconCatalogEntry[],
  query: string,
  group: string | null,
): string[] {
  const bit = group ? groupBit(group) : 0;
  const inGroup = (entry: IconCatalogEntry) => !group || (entry[2] & bit) !== 0;
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return catalog.filter(inGroup).map((entry) => entry[0]);

  const phrase = terms.join("-");
  const ranked: { name: string; rank: number; order: number }[] = [];
  catalog.forEach((entry, order) => {
    if (!inGroup(entry)) return;
    const [name, words] = entry;
    const spaced = name.replace(/-/g, " ");
    if (!terms.every((term) => spaced.includes(term) || words.includes(term))) return;
    const rank = name === phrase ? 0 : name.startsWith(phrase) ? 1 : name.includes(phrase) ? 2 : 3;
    ranked.push({ name, rank, order });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return ranked.map((item) => item.name);
}
