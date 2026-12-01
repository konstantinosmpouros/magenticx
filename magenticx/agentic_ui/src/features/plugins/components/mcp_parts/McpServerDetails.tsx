import { useEffect, useId, useState, type ReactNode } from "react";
import { Loader2, Pencil, Plug, Trash2, X } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/shared/ui/sheet";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { cn } from "@/shared/lib/utils";
import type { McpFormTest, McpServer, McpTestResult as McpTestAnswer } from "@/shared/lib/types";
import {
  connectAction,
  lastCheckedLine,
  secretLine,
  serverHost,
  toolSummary,
} from "@/features/plugins/lib/mcpServers";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";
import { McpConnectButton } from "./McpConnectButton";
import { McpHealthChip } from "./McpHealthChip";
import { McpServerTile } from "./McpServerTile";
import { McpTestResult } from "./McpTestResult";
import { McpToolChangeBanner } from "./McpToolChangeBanner";
import { McpToolList } from "./McpToolList";

/**
 * An MCP server's Details (plan 46): a right-side sheet on a wide screen, a
 * bottom sheet on a phone (shadcn's Sheet — focus trap, Escape, the overlay
 * closes it).
 *
 * The whole picture of one server: status and last check, address, how it
 * signs in (the saved key described, never shown; OAuth Connected / Connect /
 * Reconnect), on/off, Trusted with what it means, the "Tools changed, review"
 * banner, the tools; and Test connection, Edit and Remove. `server` is read
 * from the live list, so a change made here shows at once on the row beneath.
 */
export function McpServerDetails({
  server,
  open,
  compact,
  busy,
  connecting,
  onOpenChange,
  onSetEnabled,
  onSetTrusted,
  onAcceptChange,
  onTest,
  onEdit,
  onRemove,
  onConnect,
}: {
  /** The server shown — kept while the sheet closes, so its exit has content. */
  server: McpServer | null;
  open: boolean;
  /** Phone layout: a bottom sheet. */
  compact: boolean;
  busy: boolean;
  connecting: boolean;
  onOpenChange: (open: boolean) => void;
  onSetEnabled: (server: McpServer, enabled: boolean) => void;
  onSetTrusted: (server: McpServer, trusted: boolean) => void;
  onAcceptChange: (server: McpServer) => void;
  onTest: (server: McpServer) => Promise<McpTestAnswer | null>;
  onEdit: (server: McpServer) => void;
  onRemove: (server: McpServer) => void;
  onConnect: (server: McpServer) => void;
}) {
  const trustedHintId = useId();
  const [test, setTest] = useState<McpFormTest>({ status: "idle" });
  // A new server in the sheet starts without the last one's test answer.
  const serverId = server?.id ?? null;
  useEffect(() => setTest({ status: "idle" }), [serverId]);

  const runTest = (target: McpServer) => {
    setTest({ status: "running" });
    void onTest(target).then((result) =>
      setTest(result ? { status: "done", result } : { status: "idle" }),
    );
  };

  const toolCount = server?.tools.length ?? 0;
  const connect = server ? connectAction(server) : null;
  const editable =
    server !== null &&
    (server.kind === "remote" || server.authType === "token" || server.authType === "header");
  const toolsChanged = server ? Boolean(server.pendingToolChange) || server.health === "changed" : false;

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
                <SheetDescription className="mt-0.5 flex items-center gap-2 text-[12.5px] tabular-nums">
                  <McpHealthChip server={server} />
                  <span>{toolSummary(server.tools)}</span>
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
              className={cn(
                "min-h-0 flex-1 space-y-6 overflow-y-auto",
                compact ? "px-4 py-4" : "px-5 py-5",
              )}
            >
              {toolsChanged ? (
                <McpToolChangeBanner
                  change={server.pendingToolChange}
                  busy={busy}
                  onAccept={() => onAcceptChange(server)}
                  onKeepDisabled={() => {
                    if (server.enabled) onSetEnabled(server, false);
                  }}
                />
              ) : null}

              <dl className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/70 text-[13px]">
                <Fact label="On">
                  <ToggleSwitch
                    size="sm"
                    checked={server.enabled}
                    disabled={busy}
                    onToggle={() => onSetEnabled(server, !server.enabled)}
                    label={`${server.enabled ? "Turn off" : "Turn on"} ${server.name}`}
                  />
                </Fact>
                <Fact label="Status">
                  <span className="text-right text-muted-foreground">
                    {lastCheckedLine(server.lastCheckedAt) ?? "Not checked yet"}
                  </span>
                </Fact>
                {server.kind === "builtin" ? (
                  <Fact label="Address">
                    <span className="text-muted-foreground">Built in</span>
                  </Fact>
                ) : (
                  <Fact label="Address">
                    <span className="min-w-0 truncate font-mono text-[12.5px] text-foreground" title={server.url ?? undefined}>
                      {serverHost(server.url) ?? "—"}
                    </span>
                  </Fact>
                )}
                <Fact label="Sign-in">
                  {server.authType === "oauth" ? (
                    <span className="flex items-center gap-2">
                      <span className="text-muted-foreground">
                        {server.oauth?.state === "connected"
                          ? "Connected"
                          : server.oauth?.state === "reconnect_needed"
                            ? "Reconnect needed"
                            : "Connect needed"}
                      </span>
                      {connect ? (
                        <McpConnectButton server={server} action={connect} busy={connecting} onConnect={onConnect} />
                      ) : null}
                    </span>
                  ) : server.authType === "none" ? (
                    <span className="text-muted-foreground">{server.kind === "builtin" ? "Provided by us" : "None"}</span>
                  ) : (
                    <span className="min-w-0 truncate text-right text-muted-foreground">
                      {server.authType === "header" && server.authHeader ? `${server.authHeader} · ` : ""}
                      {secretLine(server.secret)}
                    </span>
                  )}
                </Fact>
              </dl>

              {server.kind === "remote" ? (
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">Trusted</p>
                    <p id={trustedHintId} className="mt-0.5 text-[12.5px] leading-snug text-muted-foreground">
                      Off: every tool counts as one that changes things, and asks first even in
                      Autopilot. On: the server's own read-only hints count.
                    </p>
                  </div>
                  <ToggleSwitch
                    size="sm"
                    checked={server.trusted}
                    disabled={busy}
                    onToggle={() => onSetTrusted(server, !server.trusted)}
                    label={`Trust ${server.name}`}
                    describedBy={trustedHintId}
                  />
                </div>
              ) : null}

              <McpTestResult test={test} />

              <div>
                <div className="mb-2.5 flex items-baseline gap-2">
                  <h3 className="text-sm font-semibold text-foreground">Tools</h3>
                  <span className="text-[13px] tabular-nums text-muted-foreground">{toolCount}</span>
                </div>
                {toolCount > 0 ? (
                  <McpToolList serverName={server.name} tools={server.tools} layout="sheet" />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {connect ? "Connect to see this server's tools." : "This server lists no tools."}
                  </p>
                )}
              </div>
            </div>

            <div
              className={cn(
                "flex flex-wrap items-center gap-2 border-t border-border/70",
                compact ? "px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3" : "px-5 py-3.5",
              )}
            >
              <Button
                type="button"
                variant="outline"
                onClick={() => runTest(server)}
                disabled={test.status === "running" || busy}
                className={cn(PILL_BUTTON, TOUCH_HIT)}
              >
                {test.status === "running" ? <Loader2 className="animate-spin" aria-hidden /> : <Plug aria-hidden />}
                Test
              </Button>
              {editable ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onEdit(server)}
                  className={cn(PILL_BUTTON, TOUCH_HIT)}
                >
                  <Pencil aria-hidden />
                  Edit
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                onClick={() => onRemove(server)}
                disabled={busy}
                className={cn(
                  PILL_BUTTON,
                  TOUCH_HIT,
                  "ml-auto border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive",
                )}
              >
                <Trash2 aria-hidden />
                Remove
              </Button>
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

/** One line of the facts list: a label and its value, the value right-aligned. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center gap-3 px-3.5 py-2">
      <dt className="w-16 shrink-0 font-medium text-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-1 items-center justify-end">{children}</dd>
    </div>
  );
}
