import { useId, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useTheme } from "next-themes";
import { Check, ChevronDown, Loader2, Plus, X } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { cn, summarizeDescription } from "@/shared/lib/utils";
import { TOOL_CATEGORY_LABELS } from "@/shared/lib/consts";
import type { McpServer, McpServerTool } from "@/shared/lib/types";
import { themeFor } from "@/styles/theme/themes";
import { SoftPanel } from "@/shared/ui/surfaces";
import { countToolCategories } from "@/features/plugins/lib/mcpServers";
import { McpIcon } from "./McpIcon";

/**
 * One MCP server on the Plugins page: what it is, how many tools it brings and
 * what kind (Read / Change / Destructive, from the server's own hints), Install
 * or Remove, and its tools one click away.
 *
 * The same SoftPanel card chrome as the Skills tab's pool cards, so the two
 * tabs read as one library. Remove needs no confirmation: it only takes the
 * server out of your library — every agent's per-tool choices are kept and come
 * back on a reinstall — so it is a reversible toggle, not a deletion.
 */
export function McpServerCard({
  server,
  busy,
  onInstall,
  onRemove,
  reduceMotion,
}: {
  server: McpServer;
  /** Its install / remove is being saved (`installed` already shows the new state). */
  busy: boolean;
  onInstall: (server: McpServer) => void;
  onRemove: (server: McpServer) => void;
  reduceMotion: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  // The PNG mark has a tone per theme mode, like the old Settings tab's.
  const { resolvedTheme } = useTheme();
  const dark = themeFor(resolvedTheme).mode === "dark";
  const counts = useMemo(() => countToolCategories(server.tools), [server.tools]);
  const toolCount = server.tools.length;
  const chips = (
    [
      ["read", counts.read],
      ["change", counts.change],
      ["destructive", counts.destructive],
    ] as const
  ).filter(([, n]) => n > 0);

  return (
    <SoftPanel className="p-4">
      <div className="flex items-start gap-3.5 max-[639px]:gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-background/60 max-[639px]:h-10 max-[639px]:w-10">
          <McpIcon size={20} variant={dark ? "white" : "darkGrey"} />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="truncate text-sm font-semibold text-foreground">{server.name}</h3>
            {server.installed ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-primary">
                <Check className="h-3 w-3" aria-hidden />
                Installed
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
            {server.description || "No description provided."}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="font-medium tabular-nums text-foreground/80">
              {toolCount} tool{toolCount === 1 ? "" : "s"}
            </span>
            {chips.map(([category, n]) => (
              <span
                key={category}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full bg-background/60 px-2 py-0.5 tabular-nums",
                  category === "destructive" && "text-destructive",
                )}
              >
                {TOOL_CATEGORY_LABELS[category]} {n}
              </span>
            ))}
          </div>
        </div>

        <div className="shrink-0">
          {busy ? (
            // The list already shows the new state (optimistic), so a busy
            // card names the write in flight: installed now = installing.
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled
              aria-busy
              className="h-8 gap-1.5 px-3 text-xs [@media(pointer:coarse)]:min-h-11"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              {server.installed ? "Installing…" : "Removing…"}
            </Button>
          ) : server.installed ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onRemove(server)}
              aria-label={`Remove ${server.name}`}
              className="h-8 gap-1.5 px-3 text-xs hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive [@media(pointer:coarse)]:min-h-11"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
              Remove
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              onClick={() => onInstall(server)}
              aria-label={`Install ${server.name}`}
              className="h-8 gap-1.5 px-3 text-xs [@media(pointer:coarse)]:min-h-11"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
              Install
            </Button>
          )}
        </div>
      </div>

      {toolCount > 0 ? (
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          aria-expanded={expanded}
          aria-controls={listId}
          className="mt-3 inline-flex min-h-8 items-center gap-1 rounded-lg px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
        >
          <ChevronDown
            className={cn("h-3.5 w-3.5 transition-transform", expanded && "rotate-180")}
            aria-hidden
          />
          {expanded ? "Hide tools" : `Show ${toolCount} tool${toolCount === 1 ? "" : "s"}`}
        </button>
      ) : null}

      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.ul
            id={listId}
            aria-label={`${server.name} tools`}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0, transition: { duration: 0.2, ease: "easeOut" } }}
            exit={{ opacity: 0, transition: { duration: 0.13, ease: "easeIn" } }}
            className="mt-2 divide-y divide-border/40 overflow-hidden rounded-2xl border border-border/60 bg-background/50"
          >
            {server.tools.map((tool) => (
              <McpToolRow key={tool.key} tool={tool} />
            ))}
          </motion.ul>
        ) : null}
      </AnimatePresence>
    </SoftPanel>
  );
}

/** One tool of a server: its name, what kind it is, and the first sentence of what it does. */
function McpToolRow({ tool }: { tool: McpServerTool }) {
  const { summary } = useMemo(() => summarizeDescription(tool.description), [tool.description]);
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">
          {tool.name}
        </span>
        <span
          className={cn(
            "rounded-full bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground",
            tool.category === "destructive" && "text-destructive",
          )}
        >
          {TOOL_CATEGORY_LABELS[tool.category]}
        </span>
      </div>
      {summary ? (
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
          {summary}
        </p>
      ) : null}
    </li>
  );
}
