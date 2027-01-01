/**
 * What a step says when the agent looks up its own tools (plan 59).
 *
 * `discover_tools` answers the chat with the services and built-in groups it
 * looked at and how many tools each has; `load_tools` says which tools by its
 * arguments alone. Neither ever shows a tool's definition or its raw name: a
 * service has its logo and the name the user knows, a tool its name in words.
 */
import { i18n } from "@/shared/lib/i18n";
import { isKnownTool, toolIcon, toolLabel } from "@/shared/lib/consts";

import type { McpToolOrigin, McpToolOriginOf } from "./mcpToolDirectory";
import { toolPrefix } from "./mcpToolDirectory";
import { mcpToolName } from "./mcpToolPresentation";
import { asToolArgs } from "./toolPresentation";

export const DISCOVER_TOOLS = "discover_tools";
export const LOAD_TOOLS = "load_tools";

/** One service or built-in group the agent looked at. */
export type FoundSource = { id: string; name: string; tools: number; origin: McpToolOrigin | null };

const GROUPS = ["conversations", "canvas", "charts", "skills", "notify", "automations"] as const;
const groupName = (id: string, title: string): string => {
  const known = GROUPS.find((group) => group === id);
  return known ? i18n.t(`chat:onDemand.group.${known}`) : title;
};

/** What a `discover_tools` result says was looked at; empty while it runs or when nothing matched. */
export function foundSources(result: string | undefined, originOf: McpToolOriginOf | null): FoundSource[] {
  let data: unknown;
  try {
    data = JSON.parse(result ?? "");
  } catch {
    return [];
  }
  const rows = asToolArgs(data)?.found;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row): FoundSource[] => {
    const source = asToolArgs(row);
    if (!source || typeof source.id !== "string" || typeof source.title !== "string") return [];
    const { id, title } = source as { id: string; title: string };
    const origin = source.builtin === true ? null : (originOf?.(`${toolPrefix(id)}__`) ?? null);
    const name = origin?.serverName ?? (source.builtin === true ? groupName(id, title) : title);
    return [{ id, name, tools: typeof source.tools === "number" ? source.tools : 0, origin }];
  });
}

/**
 * The title of a look at one service, with the name the user knows: the agent
 * writes the service as it likes ("Deepwiki" for DeepWiki). Null for any other look.
 */
export function lookTitle(args: unknown, result: string | undefined, originOf: McpToolOriginOf | null): string | null {
  const source = asToolArgs(args)?.source;
  if (typeof source !== "string" || !source.trim()) return null;
  const found = foundSources(result, originOf);
  const id = source.trim().toLowerCase().replace(/\s+/g, "-");
  const name = found.length === 1 ? found[0].name : (originOf?.(`${toolPrefix(id)}__`)?.serverName ?? source.trim());
  return i18n.t("chat:toolTitle.seeSource", { name });
}

/** One tool `load_tools` was asked for, as people know it. */
export type LoadedTool = { id: string; label: string; origin: McpToolOrigin | null; icon: ReturnType<typeof toolIcon> };

/** The tools a `load_tools` call names, each with its service. */
export function loadedTools(args: unknown, originOf: McpToolOriginOf | null): LoadedTool[] {
  const names = asToolArgs(args)?.names;
  if (!Array.isArray(names)) return [];
  return [...new Set(names.filter((name): name is string => typeof name === "string" && name !== ""))].map((name) => {
    const origin = originOf?.(name) ?? null;
    const label = origin
      ? mcpToolName(origin.tool, origin.serverName)
      : isKnownTool(name)
        ? toolLabel(name)
        : mcpToolName(name.slice(name.indexOf("__") > 0 ? name.indexOf("__") + 2 : 0));
    return { id: name, label, origin, icon: toolIcon(name) };
  });
}

/** The one service a step is about, for its logo; null when there is none or more than one. */
export function subjectOrigin(
  name: string,
  args: unknown,
  result: string | undefined,
  originOf: McpToolOriginOf | null,
): McpToolOrigin | null {
  const origins =
    name === LOAD_TOOLS
      ? loadedTools(args, originOf).map((tool) => tool.origin)
      : name === DISCOVER_TOOLS
        ? foundSources(result, originOf).map((source) => source.origin)
        : [];
  const [first] = origins;
  return first && origins.every((origin) => origin?.serverName === first.serverName) ? first : null;
}
