import type { ConnectorGroup, McpCatalogueCategory, SkillSection } from "@/shared/lib/types";

/**
 * Browse's categories on the two Plugins tabs (plans 51 and 58): which one a
 * connector is in is decided here, a skill's by the agents service.
 */

/**
 * The connectors' categories, in order: the fifteen catalogue categories
 * (migration 0076) folded by what the service holds. Each title is the
 * "plugins" key `connectorSections.<id>`; an empty one drops out.
 */
export const CONNECTOR_GROUPS: readonly {
  id: ConnectorGroup;
  categories: readonly McpCatalogueCategory[];
}[] = [
  { id: "mail", categories: ["comms"] },
  { id: "work", categories: ["productivity"] },
  { id: "dev", categories: ["dev", "observability"] },
  { id: "data", categories: ["data", "search", "docs", "maps"] },
  { id: "creative", categories: ["content", "image", "video", "audio", "3d"] },
  { id: "business", categories: ["finance", "automation"] },
];

/**
 * "Most popular", the shelf above the categories: the connectors most people
 * look for, in this order. An id the catalogue does not hold is skipped, and
 * one the user has moves to "Your connectors", so the list is longer than a
 * shelf.
 */
export const POPULAR_CONNECTORS: readonly string[] = [
  "gmail",
  "google-drive",
  "slack",
  "notion",
  "google-calendar",
  "github",
  "linear",
  "exa",
  "atlassian",
  "tavily",
  "stripe",
  "miro",
  "calendly",
  "huggingface",
  "context7",
  "granola",
  "gamma",
];

/**
 * The Skills tab's categories, in order. Which skill is in which is the
 * agents service's rule (`harness/skill_registry/sections.py`); the tab only
 * asks for each one's rows. Each title is the "plugins" key
 * `skillSections.<id>`.
 */
export const SKILL_SECTIONS: readonly { id: SkillSection }[] = [
  { id: "new" },
  { id: "developer" },
  { id: "ai" },
  { id: "business" },
  { id: "productivity" },
  { id: "documents" },
  { id: "security" },
];
