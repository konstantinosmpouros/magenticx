import { useCallback, useState, type ReactElement } from "react";
import { Braces } from "lucide-react";

import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { toast } from "@/shared/hooks/use-toast";
import { useStepUpReturn } from "@/shared/hooks/useStepUp";
import { cn } from "@/shared/lib/utils";
import type { McpConnectRequest, McpServer } from "@/shared/lib/types";
import { useMcpOAuthConnect } from "@/features/plugins/hooks/useMcpOAuthConnect";
import { useMcpServers } from "@/features/plugins/hooks/useMcpServers";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import { testErrorText, toolSummary } from "@/features/plugins/lib/mcpServers";
import { TOOLBAR_PILL, TOUCH_HIT_SM } from "@/features/plugins/lib/styles";
import { PluginsList } from "./plugins_parts/PluginsList";
import { AddMcpServerDialog } from "./mcp_parts/AddMcpServerDialog";
import { McpJsonPanel } from "./mcp_parts/McpJsonPanel";
import { ResponsiveModal } from "@/shared/ui/responsive-modal";
import { McpServerRow } from "./mcp_parts/McpServerRow";
import { McpServersEmpty, McpServersError, McpServersSkeleton } from "./mcp_parts/McpServersStates";
import { StepUpNotice } from "@/shared/ui/step-up-notice";

/**
 * Plugins → MCP servers (plan 46): the user's own servers — catalogue picks
 * and any remote server of their own — one row each in the page's list card.
 *
 * A row opens in place to list its tools, carries its status, Connect when it
 * needs a sign-in, its on/off switch and a ⋯ menu with the rest (Test
 * connection, Edit, Trusted, Remove); a tool change waiting for review shows
 * under its row. "+ New MCP server" (the page header, or the empty state)
 * opens the add dialog. The `mcp.json` button opens the same servers as the
 * universal `mcp.json` in a dialog, to copy, download or edit; closing it
 * drops an unapplied draft (and any key pasted in it).
 *
 * A server's tools arrive off on every agent and ask first; each agent's
 * Tools tab switches them on.
 */
export default function McpServersTab({
  userId,
  addOpen,
  onAddOpenChange,
}: {
  userId: string | null;
  /** "+ New MCP server" is open (the page header owns the button). */
  addOpen: boolean;
  onAddOpenChange: (open: boolean) => void;
}) {
  const compact = useIsMobile();
  const rowMotion = useRowMotion(0.06);
  const mcp = useMcpServers(userId);
  const { refresh } = mcp;
  const oauth = useMcpOAuthConnect({ userId, onSettled: () => void refresh() });
  const [jsonOpen, setJsonOpen] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [editId, setEditId] = useState<string | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);

  // Back from a full-page fresh sign-in (popups were blocked).
  useStepUpReturn(
    useCallback(
      (ok: boolean) => {
        toast(
          ok
            ? { title: "You're signed in again", description: "You can change saved keys for the next 10 minutes." }
            : { title: "The sign-in didn't complete", description: "Saved keys were not changed.", variant: "destructive" },
        );
        void refresh();
      },
      [refresh],
    ),
  );

  const servers = mcp.data?.servers ?? [];
  const secretsWindow = mcp.data?.secretsWindow ?? false;
  const editServer = servers.find((server) => server.id === editId) ?? null;
  const removing = servers.find((server) => server.id === removeId) ?? null;

  // Test connection from a row's menu: the answer is a toast, and the list is
  // refetched for the server's new health and tools.
  const testServer = (server: McpServer) =>
    void mcp.test(server).then((result) => {
      if (!result) return;
      toast(
        result.ok
          ? {
              title: `${server.name} answered`,
              description: result.tools.length ? `Found ${toolSummary(result.tools)}.` : "It lists no tools.",
            }
          : { title: `${server.name} didn't pass`, description: testErrorText(result.errorCode), variant: "destructive" },
      );
    });
  const connect = (request: McpConnectRequest) => void oauth.connect({ ...request, secretsWindow });
  const connectServer = (server: McpServer) => connect({ server });
  const isConnecting = (server: McpServer) => oauth.pending?.serverId === server.id;

  const dialogOpen = addOpen || editServer !== null;
  const closeDialog = (open: boolean) => {
    if (open) return;
    onAddOpenChange(false);
    setEditId(null);
  };

  let body: ReactElement | null;
  if (mcp.loading) {
    body = <McpServersSkeleton />;
  } else if (!mcp.data) {
    body = mcp.error ? <McpServersError onRetry={mcp.retry} /> : null;
  } else if (servers.length === 0) {
    body = <McpServersEmpty onAdd={() => onAddOpenChange(true)} />;
  } else {
    body = (
      <PluginsList label="MCP servers">
        {servers.map((server, index) => (
          <McpServerRow
            key={server.id}
            server={server}
            busy={mcp.isBusy(server.id)}
            connecting={isConnecting(server)}
            compact={compact}
            expanded={Boolean(expanded[server.id])}
            onToggle={() => setExpanded((prev) => ({ ...prev, [server.id]: !prev[server.id] }))}
            onSetEnabled={(target, enabled) => void mcp.setEnabled(target, enabled)}
            onSetTrusted={(target, trusted) => void mcp.setTrusted(target, trusted)}
            onAcceptChange={(target) => void mcp.acceptToolChange(target)}
            onTest={testServer}
            onEdit={(target) => setEditId(target.id)}
            onRemove={(target) => setRemoveId(target.id)}
            onConnect={connectServer}
            motionProps={rowMotion(index)}
          />
        ))}
      </PluginsList>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">
          Your servers. Their tools start off on every agent.
        </p>
        <button
          type="button"
          onClick={() => setJsonOpen(true)}
          aria-haspopup="dialog"
          className={cn(TOOLBAR_PILL, TOUCH_HIT_SM, "shrink-0 gap-2 pl-2.5 [&_svg]:text-primary")}
        >
          <Braces aria-hidden />
          <span className="font-mono">mcp.json</span>
        </button>
      </div>

      {oauth.pending && !oauth.stepUpPending ? (
        <StepUpNotice onCancel={oauth.cancel}>
          {`Finish signing in to ${oauth.pending.serverName} in the window that opened.`}
        </StepUpNotice>
      ) : null}
      {oauth.stepUpPending ? <StepUpNotice onCancel={oauth.cancel} /> : null}

      {body}

      <ResponsiveModal
        open={jsonOpen}
        onOpenChange={setJsonOpen}
        compact={compact}
        wide
        title="mcp.json"
        description="Your servers in the file every MCP client reads: Claude Code, Cursor, VS Code…"
      >
        <div
          className={cn(
            "min-h-0 flex-1 overflow-y-auto",
            compact ? "px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-2" : "px-5 pb-5 pt-1",
          )}
        >
          <McpJsonPanel userId={userId} secretsWindow={secretsWindow} />
        </div>
      </ResponsiveModal>

      <AddMcpServerDialog
        open={dialogOpen}
        onOpenChange={closeDialog}
        compact={compact}
        userId={userId}
        catalogue={mcp.data?.catalogue ?? []}
        secretsWindow={secretsWindow}
        editServer={editServer}
        onSaved={mcp.upsert}
        onConnect={connect}
      />

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoveId(null))}
        title={removing ? `Remove ${removing.name}?` : "Remove server?"}
        confirmLabel="Remove"
        description={
          <>
            This removes the server, its saved key or sign-in (revoked at the provider when it
            allows) and its tool choices on every agent.
            {mcp.stepUp.pending ? (
              <StepUpNotice onCancel={mcp.stepUp.cancel} className="mt-3" />
            ) : null}
          </>
        }
        onConfirm={async () => {
          if (removing) await mcp.remove(removing);
        }}
      />
    </div>
  );
}
