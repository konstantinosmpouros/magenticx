import { cn, summarizeDescription } from "@/shared/lib/utils";
import type { McpServerTool } from "@/shared/lib/types";

/**
 * A server's tools, on its row opened in place: one plain line per tool — the
 * monospace name, then the first sentence of what it does — set on the row's
 * tinted band with no border of its own. Nothing about approvals: whether a
 * tool asks first is set per agent (its Tools tab) and per chat (the approval
 * mode), not in the library.
 *
 * The rows have no entrance of their own: the list appears with the panel
 * that holds it, and replaying a stagger on every open read as jitter.
 */
export function McpToolList({
  serverName,
  tools,
  className,
}: {
  serverName: string;
  tools: McpServerTool[];
  className?: string;
}) {
  return (
    <ul aria-label={`${serverName} tools`} className={cn("space-y-0.5", className)}>
      {tools.map((tool) => {
        // The first sentence only: MCP servers ship paragraph-long
        // descriptions that would bury the list.
        const text = summarizeDescription(tool.description).summary;
        return (
          <li
            key={tool.name}
            className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] items-baseline gap-4 py-1.5 text-[13px]"
          >
            <span className="truncate font-mono text-[12.5px] font-semibold text-foreground" title={tool.name}>
              {tool.name}
            </span>
            <span className="truncate text-muted-foreground" title={tool.description.trim() || text || undefined}>
              {text}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
