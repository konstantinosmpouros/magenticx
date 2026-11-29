// ------------------------------------------------------
// Skill Schemas
// ------------------------------------------------------
import type { SkillFile } from "../schemas";

// The pool, file and catalogue shapes are inferred from their Zod schemas
// (see `../schemas`) so the contract and the type cannot drift.
export type {
  CatalogueSearchPage,
  CatalogueSkill,
  CatalogueSkillDetail,
  PlatformSkill,
  PlatformSkillDetail,
  RemoteProvenance,
  SkillFile,
  UserSkill,
  UserSkillDetail,
} from "../schemas";

// Plugins → Skills sub-view. The tab opens on the list (your skills, the
// built-in ones folded below); the header's actions open the catalogue or the
// builder as inner pages, and their Back returns to the list. (Assigning
// skills to an agent lives on that agent's own Skills tab.)
export type SkillsSubView = "list" | "global" | "create";

// A node in a skill's folder tree, derived from a flat list of file paths.
// `path` is the full relative path to this node; folders have children.
export type SkillTreeNode = {
  name: string;
  path: string;
  isDir: boolean;
  children: SkillTreeNode[];
};

// Form payload for creating a user-owned custom skill. The folder is described
// as a list of files; exactly one must be "SKILL.md".
export type CustomSkillCreatePayload = {
  name: string;
  description: string;
  files: SkillFile[];
};

// Per-(user, agent) skill selection. Map shape is { [agentId]: Set<skillName> }
// stored as plain object so it serialises cleanly through React state.
// The bridge endpoint returns a plain string[] per (user, agent); the hook
// hydrates this map by fetching per-agent on demand.
export type UserAgentSkillSelection = Record<string, string[]>;

/**
 * One agent's skill assignments, as an agent's Skills tab needs them: the
 * shell's skill library (useSkillLibrary) narrowed to the per-agent calls, so
 * the agents feature can use it without knowing the hook.
 */
export type AgentSkillAssignments = {
  /** Assigned skill names per agent id; an agent not yet loaded is absent. */
  selections: UserAgentSkillSelection;
  /** Load one agent's assignments (a no-op once loaded). */
  ensureLoaded: (agentId: string) => Promise<void>;
  isLoading: (agentId: string) => boolean;
  /** Assign or unassign one pool skill — optimistic, rolled back with a toast on failure. */
  toggleSkill: (agentId: string, skillName: string) => Promise<void>;
  isToggling: (agentId: string, skillName: string) => boolean;
};
