import { useCallback, useState, type ReactElement } from "react";
import { Braces, List } from "lucide-react";

import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { Segmented } from "@/shared/ui/segmented";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { toast } from "@/shared/hooks/use-toast";
import { useStepUpReturn } from "@/shared/hooks/useStepUp";
import type { McpConnectRequest, McpListView, McpServer } from "@/shared/lib/types";
import { useMcpOAuthConnect } from "@/features/plugins/hooks/useMcpOAuthConnect";
import { useMcpServers } from "@/features/plugins/hooks/useMcpServers";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import { readMcpListView, writeMcpListView } from "@/features/plugins/lib/mcpJson";
import { PluginsList } from "./plugins_parts/PluginsList";
import { AddMcpServerDialog } from "./mcp_parts/AddMcpServerDialog";
import { McpJsonPanel } from "./mcp_parts/McpJsonPanel";
import { McpServerDetails } from "./mcp_parts/McpServerDetails";
import { McpServerRow } from "./mcp_parts/McpServerRow";
import {
  McpJsonSkeleton,
  McpServersEmpty,
  McpServersError,
  McpServersSkeleton,
} from "./mcp_parts/McpServersStates";
import { McpStepUpNotice } from "./mcp_parts/McpStepUpNotice";

const VIEW_OPTIONS: { id: McpListView; label: string; icon: ReactElement }[] = [
  { id: "list", label: "List", icon: <List className="h-3.5 w-3.5" aria-hidden /> },
  { id: "json", label: "JSON", icon: <Braces className="h-3.5 w-3.5" aria-hidden /> },
];

/**
 * Plugins → MCP servers (plan 46): the user's own servers — catalogue picks
 * and any remote server of their own — one row each in the page's list card.
 *
 * A row opens in place to list its tools, carries its status, Connect when it
 * needs a sign-in, and its on/off switch; Details opens a sheet with the rest
 * (Trusted, the tool-change review, Test, Edit, Remove). "+ New MCP server"
 * (the page header, or the empty state) opens the add dialog. List · JSON
 * switches the card to the same servers as the universal `mcp.json`, and the
 * choice is remembered in this browser.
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
  const [view, setViewState] = useState<McpListView>(readMcpListView);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // The sheet's server is kept while it closes, so its exit animation still
  // has content; `detailOpen` alone opens and closes it.
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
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

  const setView = (next: McpListView) => {
    setViewState(next);
    writeMcpListView(next);
  };

  const servers = mcp.data?.servers ?? [];
  const secretsWindow = mcp.data?.secretsWindow ?? false;
  const detail = servers.find((server) => server.id === detailId) ?? null;
  const editServer = servers.find((server) => server.id === editId) ?? null;
  const removing = servers.find((server) => server.id === removeId) ?? null;

  const openDetails = (serverId: string) => {
    setDetailId(serverId);
    setDetailOpen(true);
  };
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
  if (view === "json") {
    body = mcp.loading ? (
      <McpJsonSkeleton />
    ) : (
      <McpJsonPanel userId={userId} secretsWindow={secretsWindow} />
    );
  } else if (mcp.loading) {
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
            onDetails={() => openDetails(server.id)}
            onSetEnabled={(target, enabled) => void mcp.setEnabled(target, enabled)}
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
          {view === "json"
            ? "Your servers as mcp.json, the file every MCP client reads."
            : "Your servers. Their tools start off on every agent."}
        </p>
        <div className="w-40 shrink-0">
          <Segmented
            value={view}
            options={VIEW_OPTIONS}
            onChange={setView}
            ariaLabel="Show MCP servers as"
            size="sm"
          />
        </div>
      </div>

      {oauth.pending && !oauth.stepUpPending ? (
        <McpStepUpNotice onCancel={oauth.cancel}>
          {`Finish signing in to ${oauth.pending.serverName} in the window that opened.`}
        </McpStepUpNotice>
      ) : null}
      {oauth.stepUpPending ? <McpStepUpNotice onCancel={oauth.cancel} /> : null}

      {body}

      <McpServerDetails
        server={detail}
        open={detailOpen}
        compact={compact}
        busy={detail ? mcp.isBusy(detail.id) : false}
        connecting={detail ? isConnecting(detail) : false}
        onOpenChange={setDetailOpen}
        onSetEnabled={(target, enabled) => void mcp.setEnabled(target, enabled)}
        onSetTrusted={(target, trusted) => void mcp.setTrusted(target, trusted)}
        onAcceptChange={(target) => void mcp.acceptToolChange(target)}
        onTest={mcp.test}
        onEdit={(target) => setEditId(target.id)}
        onRemove={(target) => setRemoveId(target.id)}
        onConnect={connectServer}
      />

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
              <McpStepUpNotice onCancel={mcp.stepUp.cancel} className="mt-3" />
            ) : null}
          </>
        }
        onConfirm={async () => {
          if (removing && (await mcp.remove(removing))) setDetailOpen(false);
        }}
      />
    </div>
  );
}
