import type { McpCatalogueCategory, PluginsGroup } from "@/shared/lib/types";

/**
 * Browse's group row (plan 51): the fifteen MCP categories (migration 0076)
 * folded into six tabs. The fine category stays on each card. Skills carry a
 * free-text folder name, not a category, so they show only under All.
 */
export const PLUGINS_GROUPS: readonly {
  id: PluginsGroup;
  label: string;
  categories: readonly McpCatalogueCategory[];
}[] = [
  { id: "knowledge", label: "Knowledge", categories: ["docs", "search"] },
  { id: "dev", label: "Developer", categories: ["dev", "observability"] },
  { id: "data", label: "Data", categories: ["data"] },
  { id: "work", label: "Work", categories: ["productivity", "comms", "content"] },
  { id: "creative", label: "Creative", categories: ["image", "video", "audio", "3d"] },
  { id: "business", label: "Business", categories: ["finance", "automation", "maps"] },
];

/** The group a category belongs to (every category has exactly one; a test guards it). */
export const groupOf = (category: McpCatalogueCategory): PluginsGroup | null =>
  PLUGINS_GROUPS.find((group) => group.categories.includes(category))?.id ?? null;
