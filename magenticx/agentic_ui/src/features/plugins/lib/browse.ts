import type {
  CatalogueSkill,
  ConnectorGroup,
  McpCatalogueEntry,
  McpServer,
  PluginsFilter,
  PluginsGroup,
  PluginsKind,
  PluginsNeed,
  PluginsSection,
  PluginsShow,
  SkillSection,
  UserSkill,
} from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";
import { isConnector, isConnectorEntry } from "@/shared/lib/connectors";
import {
  CONNECTOR_GROUPS,
  FEATURED_CONNECTORS,
  FEATURED_SERVERS,
  PLUGINS_GROUPS,
  POPULAR_CONNECTORS,
  SKILL_SECTIONS,
  groupOf,
} from "./groups";
import { categoryLabel } from "./mcpServers";
import { SHOW_PARAM } from "./routes";
import { isPluginsShow } from "./showStorage";

/**
 * The Plugins list (plan 51, v4 layout): three kind tabs — MCP servers, skills,
 * connectors — each a run of sections of compact rows, a section's › opening
 * its full list. The MCP catalogue is a short list the bridge sends whole, so
 * it is matched here; skills are searched on the server (`useCatalogueSearch`)
 * with the same words. What the user installed is not a page of its own but a
 * filter (`show`) that stays on across the kinds.
 */

export const NO_FILTER: PluginsFilter = { need: "any", show: "all" };

/** The URL parameters the list keeps its state in (replaced, never pushed, as the user types). */
export const BROWSE_PARAMS = {
  query: "q",
  kind: "kind",
  section: "section",
  need: "need",
  show: SHOW_PARAM,
  page: "page",
} as const;

/** The kind tabs, in order; the first is the default and keeps the bare URL. Each label is the "plugins" key `kinds.<id>`. */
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
  "popular",
  "featured",
  ...CONNECTOR_GROUPS.map((group) => group.id),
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

/**
 * The filter read from the URL; an unknown need reads as "any". A URL that
 * does not say what to show uses `remembered`, the choice the user left on.
 */
export const parseFilter = (params: URLSearchParams, remembered: PluginsShow = "all"): PluginsFilter => {
  const need = params.get(BROWSE_PARAMS.need) ?? "";
  const show = params.get(BROWSE_PARAMS.show);
  return {
    need: NEEDS.has(need) ? (need as PluginsNeed) : "any",
    show: isPluginsShow(show) ? show : remembered,
  };
};

/**
 * Write the filter into the URL in place. A default choice leaves its
 * parameter out, except "all" while another choice is remembered: the bare
 * URL would mean that one.
 */
export const writeFilter = (
  params: URLSearchParams,
  filter: PluginsFilter,
  remembered: PluginsShow = "all",
): void => {
  if (filter.need === "any") params.delete(BROWSE_PARAMS.need);
  else params.set(BROWSE_PARAMS.need, filter.need);
  if (filter.show === "all" && remembered === "all") params.delete(BROWSE_PARAMS.show);
  else params.set(BROWSE_PARAMS.show, filter.show);
};

/** How many Filter-menu choices are on. */
export const filterCount = (filter: PluginsFilter): number =>
  (filter.need !== "any" ? 1 : 0) + (filter.show !== "all" ? 1 : 0);

/**
 * The catalogue entries of a kind tab. A service signed in to with the user's
 * account is a connector and never also an MCP server: it is the same server,
 * so listing it twice would offer the same tools twice (plan 53). One that
 * can't be connected here yet is not listed: `laterEntries` names it.
 */
export const entriesOfKind = (entries: readonly McpCatalogueEntry[], kind: PluginsKind): McpCatalogueEntry[] =>
  kind === "skill" ? [] : entries.filter(
        (entry) => isConnectorEntry(entry) === (kind === "connector") && (entry.available || entry.added),
      );

/** The connectors that can't be connected here yet: the tab's last line, each opening its page. */
export const laterEntries = (entries: readonly McpCatalogueEntry[]): McpCatalogueEntry[] =>
  entries.filter((entry) => isConnectorEntry(entry) && !entry.available && !entry.added);

/** The user's servers of a kind tab, split the same way. */
export const serversOfKind = (servers: readonly McpServer[], kind: PluginsKind): McpServer[] =>
  kind === "skill" ? [] : servers.filter((server) => isConnector(server) === (kind === "connector"));

/** What adding a catalogue server asks for: an OAuth sign-in, a required key, or nothing (an optional key is free). */
export const entryNeed = (entry: McpCatalogueEntry): PluginsNeed =>
  entry.authType === "oauth" ? "sign_in" : entry.authType === "token" && !entry.key?.optional ? "key" : "free";

/**
 * What a server the user has asks for: its catalogue entry's answer (an
 * optional key is free), else how the server itself signs in.
 */
export const serverNeed = (server: McpServer, catalogue: readonly McpCatalogueEntry[]): PluginsNeed => {
  const entry = server.catalogueId ? catalogue.find((row) => row.id === server.catalogueId) : undefined;
  if (entry) return entryNeed(entry);
  return server.authType === "oauth" ? "sign_in" : server.authType === "none" ? "free" : "key";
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
      (filter.need === "any" || filter.need === entryNeed(entry)) &&
      (filter.show === "all" || (filter.show === "installed") === entry.added) &&
      matches(needle, [entry.name, entry.id, entry.description, categoryLabel(entry.category), ...entry.toolsHint]),
  );
};

/** The user's servers a search and the Needs choice keep, in their own order. */
export const filterServers = (
  servers: readonly McpServer[],
  catalogue: readonly McpCatalogueEntry[],
  query: string,
  need: PluginsFilter["need"],
): McpServer[] => {
  const needle = query.trim().toLowerCase();
  return servers.filter(
    (server) =>
      (need === "any" || need === serverNeed(server, catalogue)) &&
      matches(needle, [server.name, server.id, server.url ?? "", ...server.tools.map((tool) => tool.name)]),
  );
};

/** The servers the user added by their URL: the catalogue does not list them, so the list adds them itself. */
export const ownServers = (servers: readonly McpServer[]): McpServer[] =>
  servers.filter((server) => server.kind === "remote");

/** The user's skills a search and the Needs choice keep. */
export const filterMySkills = (
  skills: readonly UserSkill[],
  query: string,
  need: PluginsFilter["need"],
): UserSkill[] => {
  const needle = query.trim().toLowerCase();
  return need === "any" || need === "free"
    ? skills.filter((skill) => matches(needle, [skill.name, skill.description, skill.category]))
    : [];
};

/** The skills the user made: like `ownServers`, only the list itself can show them. */
export const ownSkills = (skills: readonly UserSkill[]): UserSkill[] =>
  skills.filter((skill) => skill.type === "custom");

type McpSectionId = "featured" | PluginsGroup;
type ConnectorSectionId = "popular" | "featured" | ConnectorGroup;

/** One section of MCP servers or connectors: its id and its servers. */
export type McpSection = { id: McpSectionId | ConnectorSectionId; entries: McpCatalogueEntry[] };

/** The MCP tab's sections, in order: "New & noteworthy", then each group that has servers. */
export const mcpSections = (entries: readonly McpCatalogueEntry[]): McpSection[] => {
  const featured = FEATURED_SERVERS.flatMap((id) => entries.filter((entry) => entry.id === id));
  return [
    { id: "featured" as const, entries: featured },
    ...PLUGINS_GROUPS.map((group) => ({
      id: group.id,
      entries: entries.filter((entry) => groupOf(entry.category) === group.id),
    })),
  ].filter((section) => section.entries.length > 0);
};

/** The Connectors tab's sections, in order: the two shelves, then each group that has connectors. */
export const connectorSections = (entries: readonly McpCatalogueEntry[]): McpSection[] => {
  const shelf = (ids: readonly string[]) => ids.flatMap((id) => entries.filter((entry) => entry.id === id));
  return [
    { id: "popular" as const, entries: shelf(POPULAR_CONNECTORS) },
    { id: "featured" as const, entries: shelf(FEATURED_CONNECTORS) },
    ...CONNECTOR_GROUPS.map((group) => ({
      id: group.id,
      entries: entries.filter((entry) => group.categories.includes(entry.category)),
    })),
  ].filter((section) => section.entries.length > 0);
};

/** A section's title on its tab, in the language on screen. */
export const sectionTitle = (kind: PluginsKind, section: PluginsSection): string =>
  kind === "connector"
    ? i18n.t(`plugins:connectorSections.${section as ConnectorSectionId}`)
    : i18n.t(`plugins:groups.${section as McpSectionId}`);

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
  skillsMeetNeed(filter)
    ? skills.filter((skill) => filter.show === "all" || (filter.show === "installed") === added.has(skill.skillId))
    : [];

/** What each Filter-menu row would show if picked; undefined where it is not known (the skill catalogue is on the server). */
export type FilterCounts = {
  show: (show: PluginsShow) => number | undefined;
  need: (need: PluginsNeed | "any") => number | undefined;
};

/** The Filter menu's counts on a kind tab, for the search and the filter as they are. */
export const filterCounts = ({
  kind,
  catalogue: allEntries,
  servers: allServers,
  mySkills,
  query,
  filter,
}: {
  kind: PluginsKind;
  catalogue: readonly McpCatalogueEntry[];
  servers: readonly McpServer[];
  mySkills: readonly UserSkill[];
  query: string;
  filter: PluginsFilter;
}): FilterCounts => {
  if (kind !== "skill") {
    const catalogue = entriesOfKind(allEntries, kind);
    const servers = serversOfKind(allServers, kind);
    const count = (show: PluginsShow, need: PluginsNeed | "any"): number =>
      show === "installed"
        ? filterServers(servers, catalogue, query, need).length
        : filterEntries(catalogue, query, { need, show }).length +
          (show === "all" ? filterServers(ownServers(servers), catalogue, query, need).length : 0);
    return { show: (show) => count(show, filter.need), need: (need) => count(filter.show, need) };
  }
  return {
    show: (show) =>
      show === "installed" ? filterMySkills(mySkills, query, filter.need).length : undefined,
    need: () => undefined,
  };
};
