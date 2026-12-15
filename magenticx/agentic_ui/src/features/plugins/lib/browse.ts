import type {
  CatalogueSkill,
  McpCatalogueEntry,
  PluginsFilter,
  PluginsKind,
  PluginsNeed,
  PluginsSection,
  SkillSection,
} from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";
import { FEATURED_SERVERS, PLUGINS_GROUPS, SKILL_SECTIONS, groupOf } from "./groups";
import { categoryLabel } from "./mcpServers";

/**
 * Browse (plan 51, v4 layout): three kind tabs — MCP servers, skills,
 * connectors — each a run of sections of compact rows, a section's › opening
 * its full list. The MCP catalogue is a short list the bridge sends whole, so
 * it is matched here; skills are searched on the server (`useCatalogueSearch`)
 * with the same words.
 */

export const NO_FILTER: PluginsFilter = { need: "any", hideAdded: false };

/** The URL parameters Browse keeps its state in (replaced, never pushed, as the user types). */
export const BROWSE_PARAMS = {
  query: "q",
  kind: "kind",
  section: "section",
  need: "need",
  hide: "hide",
  page: "page",
} as const;

/** The kind tabs, in order; the first is the default and keeps the bare URL. */
/** Each tab's label is the "plugins" key `kinds.<id>`. */
export const KIND_TABS: readonly { id: PluginsKind }[] = [{ id: "mcp" }, { id: "skill" }, { id: "connector" }];

/** Rows a section shows before its › (three per column on a wide screen). */
export const SECTION_ROWS = 6;

/**
 * A full list (a section's ›, a search, a filter) is paged to fit the
 * screen: the list takes the space above its pinned page row and a page
 * holds the whole rows that fit (`useFitPageSize`). These are a row's height
 * before one can be measured, and the fewest rows a page holds on a short
 * window.
 */
export const PAGED_ROWS = { rowHeight: 58, minRows: 4 } as const;

/** The page number in the URL; anything missing or malformed reads as page 1. */
export const parsePage = (params: URLSearchParams): number => {
  const page = Number.parseInt(params.get(BROWSE_PARAMS.page) ?? "", 10);
  return Number.isFinite(page) && page > 1 ? page : 1;
};

/** How many pages `total` items fill (at least one, so an empty list is page 1 of 1). */
export const pageCountOf = (total: number, size: number): number => Math.max(1, Math.ceil(total / size));

/**
 * The page buttons to draw: always the first and last page, the current one
 * with its neighbours, and a gap where pages are skipped. The row keeps seven
 * slots once there are more than seven pages, so it never changes width as
 * the user pages through.
 */
export const pageItems = (page: number, count: number): (number | "gap")[] => {
  if (count <= 7) return Array.from({ length: count }, (_, index) => index + 1);
  const low = Math.max(2, Math.min(page - 1, count - 4));
  const high = Math.min(count - 1, Math.max(page + 1, 5));
  const items: (number | "gap")[] = [1];
  if (low > 2) items.push("gap");
  for (let item = low; item <= high; item += 1) items.push(item);
  if (high < count - 1) items.push("gap");
  items.push(count);
  return items;
};

/** The Filter menu's Needs rows. */
/** Each row's words are the "plugins" keys `needs.<id>.label` and `needs.<id>.short`. */
export const NEED_OPTIONS: readonly { id: PluginsNeed | "any" }[] = [
  { id: "any" },
  { id: "free" },
  { id: "key" },
  { id: "sign_in" },
];

const KINDS = new Set<string>(KIND_TABS.map((tab) => tab.id));
const NEEDS = new Set<string>(["free", "key", "sign_in"]);
const SECTIONS = new Set<string>([
  "featured",
  ...PLUGINS_GROUPS.map((group) => group.id),
  ...SKILL_SECTIONS.map((section) => section.id),
]);

/** The kind tab in the URL; missing or unknown opens MCP servers. */
export const parseKind = (params: URLSearchParams): PluginsKind => {
  const kind = params.get(BROWSE_PARAMS.kind) ?? "";
  return KINDS.has(kind) ? (kind as PluginsKind) : "mcp";
};

/** The section whose full list is open, if any. */
export const parseSection = (params: URLSearchParams): PluginsSection | null => {
  const section = params.get(BROWSE_PARAMS.section) ?? "";
  return SECTIONS.has(section) ? (section as PluginsSection) : null;
};

/** Browse's filter read from the URL; anything unknown reads as "any". */
export const parseFilter = (params: URLSearchParams): PluginsFilter => {
  const need = params.get(BROWSE_PARAMS.need) ?? "";
  return {
    need: NEEDS.has(need) ? (need as PluginsNeed) : "any",
    hideAdded: params.get(BROWSE_PARAMS.hide) === "1",
  };
};

/** Write Browse's filter into the URL in place (a default choice leaves its parameter out). */
export const writeFilter = (params: URLSearchParams, filter: PluginsFilter): void => {
  if (filter.need === "any") params.delete(BROWSE_PARAMS.need);
  else params.set(BROWSE_PARAMS.need, filter.need);
  if (filter.hideAdded) params.set(BROWSE_PARAMS.hide, "1");
  else params.delete(BROWSE_PARAMS.hide);
};

/** How many Filter-menu choices are on. */
export const filterCount = (filter: PluginsFilter): number =>
  (filter.need !== "any" ? 1 : 0) + (filter.hideAdded ? 1 : 0);

/** What adding a catalogue server asks for: an OAuth sign-in, a required key, or nothing (an optional key is free). */
export const entryNeed = (entry: McpCatalogueEntry): PluginsNeed =>
  entry.authType === "oauth" ? "sign_in" : entry.authType === "token" && !entry.key?.optional ? "key" : "free";

const matches = (needle: string, fields: readonly string[]): boolean =>
  !needle || fields.some((field) => field.toLowerCase().includes(needle));

/** The catalogue servers a search and a filter keep, in the bridge's order. */
export const filterEntries = (
  entries: readonly McpCatalogueEntry[],
  query: string,
  filter: PluginsFilter,
): McpCatalogueEntry[] => {
  const needle = query.trim().toLowerCase();
  return entries.filter(
    (entry) =>
      (filter.need === "any" || filter.need === entryNeed(entry)) &&
      (!filter.hideAdded || !entry.added) &&
      matches(needle, [entry.name, entry.id, entry.description, categoryLabel(entry.category), ...entry.toolsHint]),
  );
};

/** One Browse section of MCP servers: its id, its title and its servers. */
export type McpSection = { id: PluginsSection; title: string; entries: McpCatalogueEntry[] };

/** The MCP tab's sections, in order: "New & noteworthy", then each group that has servers. */
export const mcpSections = (entries: readonly McpCatalogueEntry[]): McpSection[] => {
  const featured = FEATURED_SERVERS.flatMap((id) => entries.filter((entry) => entry.id === id));
  return [
    { id: "featured" as const, title: i18n.t("plugins:groups.featured"), entries: featured },
    ...PLUGINS_GROUPS.map((group) => ({
      id: group.id,
      title: i18n.t(`plugins:groups.${group.id}`),
      entries: entries.filter((entry) => groupOf(entry.category) === group.id),
    })),
  ].filter((section) => section.entries.length > 0);
};

/** A section's title (for the heading and the page row's label). */
export const sectionTitle = (section: PluginsSection): string => {
  if (section === "featured") return i18n.t("plugins:groups.featured");
  const group = PLUGINS_GROUPS.find((item) => item.id === section);
  return group ? i18n.t(`plugins:groups.${group.id}`) : section;
};

/** A Skills-tab section's title, or null for an id that is not one. */
export const skillSectionTitle = (section: string | null): string | null =>
  SKILL_SECTIONS.some((item) => item.id === section)
    ? i18n.t(`plugins:skillSections.${section as SkillSection}`)
    : null;

/** Whether skills meet a filter's need at all: they are free. */
export const skillsMeetNeed = (filter: PluginsFilter): boolean => filter.need === "any" || filter.need === "free";

/** The skill results a filter keeps (the search itself ran on the server). */
export const filterSkills = (
  skills: readonly CatalogueSkill[],
  filter: PluginsFilter,
  added: ReadonlySet<string>,
): CatalogueSkill[] =>
  skillsMeetNeed(filter) ? skills.filter((skill) => !filter.hideAdded || !added.has(skill.skillId)) : [];

/** The counts beside each Needs row on the MCP tab: what picking it would show. */
export const needCounts =
  (entries: readonly McpCatalogueEntry[]) =>
  (need: PluginsNeed | "any"): number =>
    need === "any" ? entries.length : entries.filter((entry) => entryNeed(entry) === need).length;

export type NeedCounts = ReturnType<typeof needCounts>;
