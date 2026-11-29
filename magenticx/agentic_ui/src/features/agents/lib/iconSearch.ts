/**
 * The agent icon picker's model: the groups its chips filter by and the search
 * over the generated Lucide catalog (`iconCatalog.ts`). Pure, so the picker's
 * filtering is tested without rendering it.
 */

/** One catalog row: `[kebab name, search words, group mask]`. */
export type IconCatalogEntry = readonly [name: string, words: string, groups: number];

export type IconGroup = { id: string; label: string };

/**
 * The chips, in order; bit `i` of an entry's mask is `ICON_GROUPS[i]`. The ids
 * match the `GROUPS` list in `scripts/lucide-icon-catalog.mjs`, which decides
 * which icons fall in each.
 */
export const ICON_GROUPS: readonly IconGroup[] = [
  { id: "people", label: "People" },
  { id: "work", label: "Work" },
  { id: "education", label: "Education" },
  { id: "science", label: "Science" },
  { id: "health", label: "Health" },
  { id: "commerce", label: "Commerce" },
  { id: "communication", label: "Communication" },
  { id: "travel", label: "Travel" },
  { id: "nature", label: "Nature" },
  { id: "tech", label: "Tech" },
  { id: "faith", label: "Faith & culture" },
  { id: "arts", label: "Arts" },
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
