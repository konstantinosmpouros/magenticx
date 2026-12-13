import type {
  CatalogueSkill,
  McpCatalogueEntry,
  PluginsFilter,
  PluginsGroup,
  PluginsKind,
  PluginsNeed,
} from "@/shared/lib/types";
import { PLUGINS_GROUPS, groupOf } from "./groups";
import { categoryLabel } from "./mcpServers";

/**
 * Browse (plan 51): one catalogue for skills and MCP servers, one search, the
 * group row and the Filter menu. The MCP catalogue is a short list the bridge
 * sends whole, so it is matched here; skills are searched on the server
 * (`useCatalogueSearch`) with the same words.
 */

export const NO_FILTER: PluginsFilter = { kind: "all", need: "any", group: "all", hideAdded: false };

/** The URL parameters Browse keeps its state in (replaced, never pushed, as the user types). */
export const BROWSE_PARAMS = {
  query: "q",
  group: "group",
  kind: "kind",
  need: "need",
  hide: "hide",
  page: "page",
} as const;

/** How many items each shelf shows before "Show all" while nothing narrows the page. */
export const SHELF_SIZE: Record<PluginsKind, number> = { mcp: 9, skill: 5 };

/**
 * How many items one page holds when a kind is listed alone (a Type filter,
 * "Show all", or a search only one kind answers): enough to fill a screen.
 * MCP pages are whole rows of cards at every width (12 = 4 rows of 3, 6 of 2).
 */
export const PAGE_SIZE: Record<"desktop" | "phone", Record<PluginsKind, number>> = {
  desktop: { mcp: 12, skill: 20 },
  phone: { mcp: 6, skill: 12 },
};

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

/** The Filter menu's Type rows. */
export const KIND_OPTIONS: readonly { id: PluginsKind | "all"; label: string; short: string }[] = [
  { id: "all", label: "All types", short: "All" },
  { id: "mcp", label: "MCP servers", short: "MCP" },
  { id: "skill", label: "Skills", short: "Skills" },
];

/** The Filter menu's Needs rows. */
export const NEED_OPTIONS: readonly { id: PluginsNeed | "any"; label: string; short: string }[] = [
  { id: "any", label: "Anything", short: "Any" },
  { id: "free", label: "Free, no sign-in", short: "Free" },
  { id: "key", label: "An API key", short: "Key" },
  { id: "sign_in", label: "A sign-in", short: "Sign-in" },
];

const KINDS = new Set<string>(["mcp", "skill"]);
const NEEDS = new Set<string>(["free", "key", "sign_in"]);
const GROUPS = new Set<string>(PLUGINS_GROUPS.map((group) => group.id));

/** Browse's filter read from the URL; anything unknown reads as "all". */
export const parseFilter = (params: URLSearchParams): PluginsFilter => {
  const kind = params.get(BROWSE_PARAMS.kind) ?? "";
  const need = params.get(BROWSE_PARAMS.need) ?? "";
  const group = params.get(BROWSE_PARAMS.group) ?? "";
  return {
    kind: KINDS.has(kind) ? (kind as PluginsKind) : "all",
    need: NEEDS.has(need) ? (need as PluginsNeed) : "any",
    group: GROUPS.has(group) ? (group as PluginsGroup) : "all",
    hideAdded: params.get(BROWSE_PARAMS.hide) === "1",
  };
};

/** The URL with Browse's filter written in (a default choice leaves its parameter out). */
export const withFilter = (params: URLSearchParams, filter: PluginsFilter): URLSearchParams => {
  const out = new URLSearchParams(params);
  const set = (key: string, value: string | null) => (value ? out.set(key, value) : out.delete(key));
  set(BROWSE_PARAMS.kind, filter.kind === "all" ? null : filter.kind);
  set(BROWSE_PARAMS.need, filter.need === "any" ? null : filter.need);
  set(BROWSE_PARAMS.group, filter.group === "all" ? null : filter.group);
  set(BROWSE_PARAMS.hide, filter.hideAdded ? "1" : null);
  return out;
};

/** How many Filter-menu choices are on (the group row has its own tabs). */
export const filterCount = (filter: PluginsFilter): number =>
  (filter.kind !== "all" ? 1 : 0) + (filter.need !== "any" ? 1 : 0) + (filter.hideAdded ? 1 : 0);

/** What adding a catalogue server asks for: an OAuth sign-in, a required key, or nothing (an optional key is free). */
export const entryNeed = (entry: McpCatalogueEntry): PluginsNeed =>
  entry.authType === "oauth" ? "sign_in" : entry.authType === "token" && !entry.key?.optional ? "key" : "free";

/** A catalogue card's foot line: what adding the server will ask for. */
export const needText = (entry: McpCatalogueEntry): string => {
  const need = entryNeed(entry);
  if (need === "sign_in") return `Sign in with ${entry.name}`;
  if (need === "key") return "Needs an API key";
  return entry.key?.optional ? "Free, key optional" : "Free, no sign-in";
};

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
      (filter.kind === "all" || filter.kind === "mcp") &&
      (filter.need === "any" || filter.need === entryNeed(entry)) &&
      (filter.group === "all" || groupOf(entry.category) === filter.group) &&
      (!filter.hideAdded || !entry.added) &&
      matches(needle, [entry.name, entry.id, entry.description, categoryLabel(entry.category), ...entry.toolsHint]),
  );
};

/** Whether skills belong on the page at all: they are free, and in no group. */
export const skillsShown = (filter: PluginsFilter): boolean =>
  (filter.kind === "all" || filter.kind === "skill") &&
  (filter.need === "any" || filter.need === "free") &&
  filter.group === "all";

/** The skill results a filter keeps (the search itself ran on the server). */
export const filterSkills = (
  skills: readonly CatalogueSkill[],
  filter: PluginsFilter,
  added: ReadonlySet<string>,
): CatalogueSkill[] =>
  skillsShown(filter) ? skills.filter((skill) => !filter.hideAdded || !added.has(skill.skillId)) : [];

/** The counts beside each Filter-menu row: what picking that row would show, under the group tab. */
export const filterCounts = (
  entries: readonly McpCatalogueEntry[],
  skillTotal: number,
  filter: PluginsFilter,
) => {
  const inGroup = entries.filter((entry) => filter.group === "all" || groupOf(entry.category) === filter.group);
  const skills = filter.group === "all" ? skillTotal : 0;
  return {
    kind: (kind: PluginsKind | "all"): number =>
      kind === "all" ? inGroup.length + skills : kind === "skill" ? skills : inGroup.length,
    need: (need: PluginsNeed | "any"): number =>
      need === "any"
        ? inGroup.length + skills
        : inGroup.filter((entry) => entryNeed(entry) === need).length + (need === "free" ? skills : 0),
  };
};

export type FilterCounts = ReturnType<typeof filterCounts>;
