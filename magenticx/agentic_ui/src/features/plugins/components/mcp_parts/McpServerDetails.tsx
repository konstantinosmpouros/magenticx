import { X } from "lucide-react";

import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/shared/ui/sheet";
import { cn } from "@/shared/lib/utils";
import type { McpServer } from "@/shared/lib/types";
import { McpInstallButton } from "./McpInstallButton";
import { McpServerTile } from "./McpServerTile";
import { McpToolList } from "./McpToolList";

/**
 * An MCP server's Details: a right-side sheet on a wide screen, a bottom sheet
 * on a phone (shadcn's Sheet, one Radix dialog either way — focus trap,
 * Escape, the overlay closes it).
 *
 * It shows only what the API knows about a server: its description, whether
 * it is installed, every tool with its access and whole description, and
 * Install / Remove. `server` is read from the live list, so an install made
 * here shows at once in the sheet and on the row beneath it.
 */
export function McpServerDetails({
  server,
  open,
  compact,
  busy,
  onOpenChange,
  onInstall,
  onRemove,
}: {
  /** The server shown — kept while the sheet closes, so its exit has content. */
  server: McpServer | null;
  open: boolean;
  /** Phone layout: a bottom sheet. */
  compact: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onInstall: (server: McpServer) => void;
  onRemove: (server: McpServer) => void;
}) {
  const toolCount = server?.tools.length ?? 0;
  return (
    <Sheet open={open && server !== null} onOpenChange={onOpenChange}>
      <SheetContent
        side={compact ? "bottom" : "right"}
        hideClose
        className={cn(
          "flex flex-col gap-0 border-border/70 bg-card p-0",
          compact ? "max-h-[88dvh] rounded-t-[1.4rem]" : "w-full sm:max-w-[440px]",
        )}
      >
        {server ? (
          <>
            {compact ? (
              <div aria-hidden className="mx-auto mt-2 h-1 w-9 rounded-full bg-border" />
            ) : null}
            <div
              className={cn(
                "flex items-center gap-3 border-b border-border/70",
                compact ? "px-4 pb-3 pt-2" : "py-4 pl-5 pr-3",
              )}
            >
              {compact ? null : <McpServerTile />}
              <div className="min-w-0 flex-1">
                <SheetTitle className="truncate text-[17px] font-semibold tracking-tight">
                  {server.name}
                </SheetTitle>
                <SheetDescription className="mt-0.5 text-[12.5px] tabular-nums">
                  {server.installed ? "Installed" : "Not installed"} · {toolCount} tool
                  {toolCount === 1 ? "" : "s"}
                </SheetDescription>
              </div>
              <SheetClose
                aria-label="Close"
                className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:coarse)]:size-11"
              >
                <X size={18} aria-hidden />
              </SheetClose>
            </div>

            <div
              className={cn("min-h-0 flex-1 overflow-y-auto", compact ? "px-4 py-4" : "px-5 py-5")}
            >
              {server.description ? (
                <p className="mb-6 whitespace-pre-line text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">
                  {server.description}
                </p>
              ) : null}
              <div className="mb-2.5 flex items-baseline gap-2">
                <h3 className="text-sm font-semibold text-foreground">Tools</h3>
                <span className="text-[13px] tabular-nums text-muted-foreground">{toolCount}</span>
              </div>
              {toolCount > 0 ? (
                <McpToolList serverName={server.name} tools={server.tools} layout="sheet" />
              ) : (
                <p className="text-sm text-muted-foreground">This server lists no tools.</p>
              )}
            </div>

            <div
              className={cn(
                "flex justify-end gap-2 border-t border-border/70",
                compact ? "px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3" : "px-5 py-3.5",
              )}
            >
              <McpInstallButton
                server={server}
                busy={busy}
                onInstall={onInstall}
                onRemove={onRemove}
                className={compact ? "h-11 flex-1" : undefined}
              />
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
