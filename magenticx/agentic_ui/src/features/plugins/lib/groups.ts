import type { McpCatalogueCategory, PluginsGroup, SkillSection } from "@/shared/lib/types";

/**
 * Browse's MCP sections (plan 51): the fifteen MCP categories (migration
 * 0076) folded into six groups, one section each after "New & noteworthy".
 * The fine category stays on the server's page.
 */
export const PLUGINS_GROUPS: readonly {
  id: PluginsGroup;
  label: string;
  categories: readonly McpCatalogueCategory[];
}[] = [
  { id: "knowledge", label: "Search & docs", categories: ["docs", "search"] },
  { id: "dev", label: "Developer tools", categories: ["dev", "observability"] },
  { id: "data", label: "Data & analytics", categories: ["data"] },
  { id: "work", label: "Work & communication", categories: ["productivity", "comms", "content"] },
  { id: "creative", label: "Creative studio", categories: ["image", "video", "audio", "3d"] },
  { id: "business", label: "Business & travel", categories: ["finance", "automation", "maps"] },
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
export const SKILL_SECTIONS: readonly { id: SkillSection; title: string }[] = [
  { id: "new", title: "New & noteworthy" },
  { id: "developer", title: "Developer tools" },
  { id: "ai", title: "AI & GPU" },
  { id: "business", title: "Business & marketing" },
  { id: "productivity", title: "Productivity & research" },
  { id: "documents", title: "Documents & content" },
  { id: "security", title: "Security" },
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
