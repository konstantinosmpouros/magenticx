import type { WorkflowNodeKindInfo } from "@/shared/lib/types";
import { PALETTE_GROUPS } from "./consts";
import { humanize } from "./schemaForm";
import { wt } from "@/features/workflows/lib/i18n";

export type PaletteGroup = { id: string; label: string; items: WorkflowNodeKindInfo[] };

/**
 * The palette's groups, in `PALETTE_GROUPS` order (a group the catalogue grows
 * later goes last, under a humanized heading), keeping only the kinds that
 * match `query` (label, kind or description) and only groups left non-empty.
 */
export function paletteGroups(catalog: readonly WorkflowNodeKindInfo[], query = ""): PaletteGroup[] {
  const needle = query.trim().toLowerCase();
  const shown = catalog.filter(
    (entry) =>
      !needle ||
      entry.label.toLowerCase().includes(needle) ||
      entry.kind.toLowerCase().includes(needle) ||
      entry.description.toLowerCase().includes(needle),
  );
  const known = new Set(PALETTE_GROUPS.map((group) => group.id));
  return [
    ...PALETTE_GROUPS.map((group) => ({ ...group, label: wt(group.label) })),
    ...[...new Set(shown.map((entry) => entry.group))]
      .filter((id) => !known.has(id))
      .map((id) => ({ id, label: humanize(id) })),
  ]
    .map((group) => ({ ...group, items: shown.filter((entry) => entry.group === group.id) }))
    .filter((group) => group.items.length > 0);
}

/** What usually follows a step of each kind (the picker's "Suggested"; default: the AI, branch and tool steps). */
const FOLLOWERS: Record<string, readonly string[]> = {
  "trigger.manual": ["fetch", "llm", "tool"],
  "trigger.schedule": ["fetch", "llm", "tool"],
  "trigger.workflow": ["llm", "agent", "tool"],
  agent: ["condition", "approval", "end"],
  fetch: ["llm", "condition", "set"],
  llm: ["condition", "router", "tool"],
  tool: ["llm", "condition", "end"],
  condition: ["llm", "tool", "end"],
  router: ["llm", "tool", "end"],
  approval: ["tool", "llm", "end"],
};
const DEFAULT_FOLLOWERS = ["llm", "condition", "tool"] as const;

/**
 * Up to three kinds that usually come after `originKind` (the step the new
 * one follows), only those the catalogue has and can run now, never a trigger.
 */
export function suggestedKinds(
  catalog: readonly WorkflowNodeKindInfo[],
  originKind: string | null,
): WorkflowNodeKindInfo[] {
  const wanted = (originKind && FOLLOWERS[originKind]) || DEFAULT_FOLLOWERS;
  return wanted
    .map((kind) => catalog.find((entry) => entry.kind === kind))
    .filter((entry): entry is WorkflowNodeKindInfo => Boolean(entry && entry.available !== false && !entry.isTrigger))
    .slice(0, 3);
}
