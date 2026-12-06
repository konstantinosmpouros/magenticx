import { useId, useState } from "react";
import { motion, type MotionProps } from "framer-motion";
import { KeyRound, MoreHorizontal, Pencil, Plug, ShieldCheck, Trash2 } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { cn } from "@/shared/lib/utils";
import type { McpServer } from "@/shared/lib/types";
import { connectAction, toolSummary } from "@/features/plugins/lib/mcpServers";
import { serverHost, serverStatus } from "@/shared/lib/mcpStatus";
import { ExpandPanel } from "../plugins_parts/ExpandPanel";
import { RowChevron } from "../plugins_parts/RowChevron";
import { McpConnectButton } from "./McpConnectButton";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { McpStatusDot } from "@/shared/ui/McpStatusDot";
import { McpToolChangeBanner } from "./McpToolChangeBanner";
import { McpToolList } from "./McpToolList";
import { McpWebSearchMark } from "./McpWebSearchMark";

const MENU_ITEM = "min-h-9 gap-2.5 [@media(pointer:coarse)]:min-h-11";

/**
 * One of the user's MCP servers on the Plugins page (plan 46): its logo with a
 * status dot on its corner (a dot before the name on phones), its name with a
 * globe when it searches the web, its host and tool count — led by the status
 * in words when it needs attention — Connect / Reconnect when it needs a
 * sign-in, its on/off switch and a ⋯ menu (Test connection, Edit, Trusted,
 * Remove) — everything a server has, on its row, with no Details sheet.
 *
 * The row opens in place to list its tools (the chevron turns over). A tool
 * change waiting for review shows under the row at once, open or not, since
 * none of the server's tools run until the user answers it. The switch, the
 * menu and Connect are siblings of the row's button — never nested in it.
 */
export function McpServerRow({
  server,
  busy,
  connecting,
  compact,
  expanded,
  onToggle,
  onSetEnabled,
  onSetTrusted,
  onAcceptChange,
  onTest,
  onEdit,
  onRemove,
  onConnect,
  motionProps,
}: {
  server: McpServer;
  /** A write on this server is being saved. */
  busy: boolean;
  /** Its OAuth sign-in is running. */
  connecting: boolean;
  /** Phone layout: no tile, the tools start at the row's edge. */
  compact: boolean;
  expanded: boolean;
  onToggle: () => void;
  onSetEnabled: (server: McpServer, enabled: boolean) => void;
  onSetTrusted: (server: McpServer, trusted: boolean) => void;
  onAcceptChange: (server: McpServer) => void;
  onTest: (server: McpServer) => void;
  onEdit: (server: McpServer) => void;
  onRemove: (server: McpServer) => void;
  onConnect: (server: McpServer) => void;
  motionProps: MotionProps;
}) {
  const toolsId = useId();
  const metaId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const touchMenuTrigger = useTouchMenuTrigger();
  const canExpand = server.tools.length > 0;
  const host = serverHost(server.url);
  const connect = connectAction(server);
  const editable =
    server.kind === "remote" ||
    server.key !== null ||
    server.authType === "token" ||
    server.authType === "header";
  // A catalogue server's only editable part is its key: Add key until one is saved, then Replace key.
  const addKey = server.kind === "catalogue" && server.secret?.state !== "saved";
  const toolsChanged = Boolean(server.pendingToolChange) || server.health === "changed";
  const status = serverStatus(server);

  const summary = (
    <>
      {compact ? null : (
        <>
          <RowChevron open={expanded} className={canExpand ? undefined : "invisible"} />
          <span className="relative shrink-0">
            <McpServerTile host={server.logoHost} name={server.name} />
            <McpStatusDot status={status} overlay />
          </span>
        </>
      )}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          {compact ? <McpStatusDot status={status} /> : null}
          <span className="truncate text-sm font-semibold text-foreground">{server.name}</span>
          {server.webSearch ? <McpWebSearchMark /> : null}
        </span>
        <span id={metaId} className="mt-1 block truncate text-xs tabular-nums text-muted-foreground">
          {/* Working: the dot says it, the words are for screen readers. Anything
              else is spelled out first, in its colour. */}
          {status.tone === "ok" ? (
            <span className="sr-only">
              <span>{status.label}</span> ·{" "}
            </span>
          ) : (
            <>
              <span
                className={cn(
                  "font-medium",
                  status.tone === "attention" && "text-warning",
                  status.tone === "error" && "text-destructive",
                )}
              >
                {status.label}
              </span>
              {" · "}
            </>
          )}
          {[host, toolSummary(server.tools)].filter(Boolean).join(" · ")}
        </span>
      </span>
    </>
  );
  const summaryClass = "flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-left";

  return (
    <motion.li
      {...motionProps}
      // The only surface that paints the row's hover.
      className="group/row transition-colors duration-150 ease-out hover:bg-[hsl(var(--hover-surface))] focus-within:bg-[hsl(var(--hover-surface))]"
    >
      <div className={cn("flex items-center gap-1.5 py-1.5 pl-2", compact ? "pr-2" : "pr-3")}>
        {canExpand ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls={toolsId}
            // The name alone: the status, host and tool count are read as its
            // description, not crammed into the button's name.
            aria-label={server.name}
            aria-describedby={metaId}
            className={cn(summaryClass, "focus-ring [@media(pointer:coarse)]:min-h-11")}
          >
            {summary}
          </button>
        ) : (
          <div className={summaryClass}>{summary}</div>
        )}

        {connect ? (
          <McpConnectButton server={server} action={connect} busy={connecting} onConnect={onConnect} />
        ) : null}
        <span className="px-1.5">
          <ToggleSwitch
            size="sm"
            checked={server.enabled}
            disabled={busy}
            onToggle={() => onSetEnabled(server, !server.enabled)}
            label={`${server.enabled ? "Turn off" : "Turn on"} ${server.name}`}
          />
        </span>

        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild {...touchMenuTrigger(() => setMenuOpen((open) => !open))}>
            <button
              type="button"
              aria-label={`More for ${server.name}`}
              className={cn(
                "grid h-9 w-9 flex-shrink-0 place-items-center rounded-[10px] text-muted-foreground transition-[background-color,color,opacity,transform] duration-150 ease-out focus-ring active:scale-[0.94] [@media(pointer:coarse)]:size-11",
                "hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground data-[state=open]:bg-[hsl(var(--hover-surface-strong))] data-[state=open]:text-foreground",
                // Quiet until the row is in play, on a mouse only: a finger
                // has no hover to reveal it.
                "[@media(hover:hover)]:opacity-60 [@media(hover:hover)]:group-hover/row:opacity-100 [@media(hover:hover)]:group-focus-within/row:opacity-100 data-[state=open]:opacity-100",
              )}
            >
              <MoreHorizontal size={18} aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[14rem]">
            <DropdownMenuItem className={MENU_ITEM} disabled={busy} onSelect={() => onTest(server)}>
              <Plug aria-hidden />
              Test connection
            </DropdownMenuItem>
            {editable ? (
              <DropdownMenuItem className={MENU_ITEM} onSelect={() => onEdit(server)}>
                {addKey ? <KeyRound aria-hidden /> : <Pencil aria-hidden />}
                {addKey ? "Add key" : server.kind === "catalogue" ? "Replace key" : "Edit"}
              </DropdownMenuItem>
            ) : null}
            {server.kind === "remote" ? (
              <DropdownMenuCheckboxItem
                checked={server.trusted}
                disabled={busy}
                onCheckedChange={(trusted) => onSetTrusted(server, trusted)}
                // The check sits on the right, so the shield lines up with
                // the other items' icons.
                className={cn(
                  MENU_ITEM,
                  "items-start py-2 pl-2 pr-8 [&>span:first-child]:left-auto [&>span:first-child]:right-2.5 [&>span:first-child]:top-2.5",
                )}
              >
                <ShieldCheck aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="min-w-0">
                  <span className="block">Trusted</span>
                  <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">
                    {server.trusted
                      ? "Its read-only tools follow your approval mode."
                      : "Every tool asks first, even in Autopilot."}
                  </span>
                </span>
              </DropdownMenuCheckboxItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              className={MENU_ITEM}
              disabled={busy}
              onSelect={() => onRemove(server)}
            >
              <Trash2 aria-hidden />
              Remove
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {toolsChanged ? (
        <McpToolChangeBanner
          change={server.pendingToolChange}
          busy={busy}
          onAccept={() => onAcceptChange(server)}
          onKeepDisabled={() => {
            if (server.enabled) onSetEnabled(server, false);
          }}
          className={cn("mb-3 mr-4", compact ? "ml-4" : "ml-24")}
        />
      ) : null}

      {canExpand ? (
        <ExpandPanel
          open={expanded}
          id={toolsId}
          // A recessed band the full width of the row, its lines starting under
          // the server's name (pl-24 = the row's padding + chevron + tile + gaps),
          // so the tools read as part of this server, not a card inside a card.
          className={cn("border-t border-border/50 bg-muted/40 py-3 pr-5", compact ? "pl-5" : "pl-24")}
        >
          <McpToolList serverName={server.name} tools={server.tools} />
        </ExpandPanel>
      ) : null}
    </motion.li>
  );
}
