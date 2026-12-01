import { cn, summarizeDescription } from "@/shared/lib/utils";
import type { McpServerTool } from "@/shared/lib/types";
import { toolAccess } from "@/features/plugins/lib/mcpServers";

/**
 * A server's tools: the monospace name and what the tool does, and in the
 * Details sheet its access as the server declares it (Read-only / Changes
 * things). Nothing about approvals: whether a tool asks first is set per
 * agent (its Tools tab) and per chat (the approval mode), not in the library.
 *
 * Two layouts of one list. `inline` (a server row opened in place) is one
 * plain line per tool — name, then the first sentence of its description — set
 * on the row's tinted band with no border of its own. `sheet` (the Details
 * panel) stacks the name over that sentence, clamped to two lines, with the
 * whole description in the hover title.
 *
 * The rows have no entrance of their own: the list appears with the panel
 * (or sheet) that holds it, and replaying a stagger on every open read as
 * jitter.
 */
export function McpToolList({
  serverName,
  tools,
  layout,
  className,
}: {
  serverName: string;
  tools: McpServerTool[];
  layout: "inline" | "sheet";
  className?: string;
}) {
  return (
    <ul
      aria-label={`${serverName} tools`}
      className={cn(
        // Inline it is plain lines on its row's band, never a box inside the
        // list's box; the Details sheet keeps one bordered list of its own.
        layout === "inline"
          ? "space-y-0.5"
          : "divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/70",
        className,
      )}
    >
      {tools.map((tool) => {
        // Both layouts show the first sentence only: MCP servers ship
        // paragraph-long descriptions that would bury the list.
        const text = summarizeDescription(tool.description).summary;
        return (
          <li
            key={tool.name}
            className={cn(
              "text-[13px]",
              layout === "inline"
                ? "grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] items-baseline gap-4 py-1.5"
                : "px-3.5 py-3",
            )}
          >
            {layout === "inline" ? (
              <>
                <span
                  className="truncate font-mono text-[12.5px] font-semibold text-foreground"
                  title={tool.name}
                >
                  {tool.name}
                </span>
                <span className="truncate text-muted-foreground" title={text || undefined}>
                  {text}
                </span>
              </>
            ) : (
              <>
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 font-mono text-[12.5px] font-semibold text-foreground [overflow-wrap:anywhere]">
                    {tool.name}
                  </span>
                  <span className="shrink-0 text-[11.5px] text-muted-foreground">{toolAccess(tool)}</span>
                </span>
                {text ? (
                  <p
                    className="mt-1 line-clamp-2 leading-relaxed text-muted-foreground [overflow-wrap:anywhere]"
                    title={tool.description.trim() || undefined}
                  >
                    {text}
                  </p>
                ) : null}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
