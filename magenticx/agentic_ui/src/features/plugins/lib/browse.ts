import type {
  ConnectorGroup,
  McpCatalogueEntry,
  McpServer,
  PlatformSkill,
  PluginsKind,
  PluginsNeed,
  PluginsSection,
  SkillSection,
  UserSkill,
} from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";
import { builtInLine, builtInName } from "./builtInSkills";
import { CONNECTOR_GROUPS, POPULAR_CONNECTORS, SKILL_SECTIONS } from "./groups";
import { categoryLabel, serverAttention } from "./mcpServers";
import { SECTION_PARAM } from "./routes";

/**
 * The Plugins list (plan 58): two tabs, Connectors and Skills, each with what
 * the user has on top ("Your connectors") and Browse under it by category.
 * What the user has shows only on top, never again in Browse. The connector
 * catalogue is a short list the bridge sends whole, so it is matched here;
 * skills are searched on the server (`useCatalogueSearch`) with the same words.
 */

/** The URL parameters the list keeps its state in (replaced, never pushed, as the user types). */
export const BROWSE_PARAMS = {
  query: "q",
  kind: "kind",
  section: SECTION_PARAM,
  page: "page",
} as const;

/** The tabs, in order; the first is the default and keeps the bare URL. Each label is the "plugins" key `kinds.<id>`. */
export const KIND_TABS: readonly { id: PluginsKind }[] = [{ id: "connector" }, { id: "skill" }];

/** Rows a list shows before its "See all": three per column on a wide screen, three on a phone. */
export const shownRows = (compact: boolean): number => (compact ? 3 : 6);

/** Rows asked of each skill category, more than are shown: what the user already has is taken out here. */
export const SKILL_SECTION_FETCH = 12;

/**
 * The skill catalogue holds over a thousand, so its full lists are paged to
 * fit the screen: the list takes the space above its pinned page row and a
 * page holds the whole rows that fit (`useFitPageSize`). These are a row's
 * height before one can be measured, and the fewest rows a page holds on a
 * short window.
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

/** The categories each tab can open, "yours" on both. */
const SECTIONS: Readonly<Record<PluginsKind, ReadonlySet<string>>> = {
  connector: new Set(["yours", "popular", ...CONNECTOR_GROUPS.map((group) => group.id)]),
  skill: new Set(["yours", ...SKILL_SECTIONS.map((section) => section.id)]),
};

/** The tab in the URL; missing or unknown opens Connectors. */
export const parseKind = (params: URLSearchParams): PluginsKind =>
  params.get(BROWSE_PARAMS.kind) === "skill" ? "skill" : "connector";

/** The list a "See all" opened on this tab, if any. */
export const parseSection = (params: URLSearchParams): PluginsSection | null => {
  const section = params.get(BROWSE_PARAMS.section) ?? "";
  return SECTIONS[parseKind(params)].has(section) ? (section as PluginsSection) : null;
};

/** What adding a connector asks for: a sign-in, a required key, or nothing (an optional key is free). */
export const entryNeed = (entry: McpCatalogueEntry): PluginsNeed =>
  entry.authType === "oauth" ? "sign_in" : entry.authType === "token" && !entry.key?.optional ? "key" : "free";

/** The connectors Browse offers: the ones the user does not have and can be connected here. */
export const browseEntries = (entries: readonly McpCatalogueEntry[]): McpCatalogueEntry[] =>
  entries.filter((entry) => entry.available && !entry.added);

/** The connectors that can't be connected here yet: Browse's last line, each opening its page. */
export const laterEntries = (entries: readonly McpCatalogueEntry[]): McpCatalogueEntry[] =>
  entries.filter((entry) => !entry.available && !entry.added);

const matches = (query: string, fields: readonly string[]): boolean => {
  const needle = query.trim().toLowerCase();
  return !needle || fields.some((field) => field.toLowerCase().includes(needle));
};

/** The catalogue connectors a search keeps, in the bridge's order. */
export const searchEntries = (entries: readonly McpCatalogueEntry[], query: string): McpCatalogueEntry[] =>
  entries.filter((entry) =>
    matches(query, [entry.name, entry.id, entry.description, categoryLabel(entry.category), ...entry.toolsHint]),
  );

/** "Your connectors", or the ones a search keeps: what needs the user first, then their own order. */
export const yourConnectors = (servers: readonly McpServer[], query: string): McpServer[] => {
  const kept = servers.filter((server) =>
    matches(query, [server.name, server.id, server.url ?? "", ...server.tools.map((tool) => tool.name)]),
  );
  return [...kept.filter((server) => serverAttention(server)), ...kept.filter((server) => !serverAttention(server))];
};

/** One of "Your skills": the user's own, or one that ships with the app and is on for every agent. */
export type YourSkill = { builtIn: false; skill: UserSkill } | { builtIn: true; skill: PlatformSkill };

/** "Your skills", or the ones a search keeps: the user's, then the built-in ones. */
export const yourSkills = (
  mine: readonly UserSkill[],
  builtIn: readonly PlatformSkill[],
  query: string,
): YourSkill[] => [
  ...mine
    .filter((skill) => matches(query, [skill.name, skill.description, skill.category]))
    .map((skill): YourSkill => ({ builtIn: false, skill })),
  ...builtIn
    .filter((skill) => matches(query, [skill.name, builtInName(skill.name), builtInLine(skill), skill.description]))
    .map((skill): YourSkill => ({ builtIn: true, skill })),
];

type ConnectorSectionId = "popular" | ConnectorGroup;

/** Browse's connector categories, in order: "Most popular", then each group that has connectors. */
export const connectorSections = (
  entries: readonly McpCatalogueEntry[],
): { id: ConnectorSectionId; entries: McpCatalogueEntry[] }[] =>
  [
    {
      id: "popular" as const,
      entries: POPULAR_CONNECTORS.flatMap((id) => entries.filter((entry) => entry.id === id)),
    },
    ...CONNECTOR_GROUPS.map((group) => ({
      id: group.id,
      entries: entries.filter((entry) => group.categories.includes(entry.category)),
    })),
  ].filter((section) => section.entries.length > 0);

/** A connector category's title, in the language on screen. */
export const connectorSectionTitle = (section: ConnectorSectionId): string =>
  i18n.t(`plugins:connectorSections.${section}`);

/** A skill category's title. */
export const skillSectionTitle = (section: SkillSection): string => i18n.t(`plugins:skillSections.${section}`);
