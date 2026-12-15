import type { McpCatalogueCategory, PluginsGroup, SkillSection } from "@/shared/lib/types";

/**
 * Browse's MCP sections (plan 51): the fifteen MCP categories (migration
 * 0076) folded into six groups, one section each after "New & noteworthy".
 * The fine category stays on the server's page.
 */
/** Each group's label is the "plugins" key `groups.<id>`. */
export const PLUGINS_GROUPS: readonly {
  id: PluginsGroup;
  categories: readonly McpCatalogueCategory[];
}[] = [
  { id: "knowledge", categories: ["docs", "search"] },
  { id: "dev", categories: ["dev", "observability"] },
  { id: "data", categories: ["data"] },
  { id: "work", categories: ["productivity", "comms", "content"] },
  { id: "creative", categories: ["image", "video", "audio", "3d"] },
  { id: "business", categories: ["finance", "automation", "maps"] },
];

/** The group a category belongs to (every category has exactly one; a test guards it). */
export const groupOf = (category: McpCatalogueCategory): PluginsGroup | null =>
  PLUGINS_GROUPS.find((group) => group.categories.includes(category))?.id ?? null;

/**
 * "New & noteworthy": the catalogue servers shown first, in this order. An id
 * the catalogue does not hold is skipped, so the list may name a server that
 * is not seeded yet.
 */
/**
 * The Skills tab's sections, in order, with their titles. Which skill is in
 * which is the agents service's rule (`harness/skill_registry/sections.py`);
 * the tab only lists the sections and asks for each one's rows.
 */
/** Each section's title is the "plugins" key `skillSections.<id>`. */
export const SKILL_SECTIONS: readonly { id: SkillSection }[] = [
  { id: "new" },
  { id: "developer" },
  { id: "ai" },
  { id: "business" },
  { id: "productivity" },
  { id: "documents" },
  { id: "security" },
];

export const FEATURED_SERVERS: readonly string[] = [
  "notion",
  "github",
  "linear",
  "context7",
  "exa",
  "perplexity",
  "stripe",
  "sentry",
  "huggingface",
  "atlassian",
  "firecrawl",
  "tavily",
];
