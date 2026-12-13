import { useMemo } from "react";
import { Globe, Search } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { InfoCard } from "@/shared/ui/surfaces";
import type { PluginsMcp } from "@/features/plugins/hooks/usePluginsMcp";
import { serverPageModel } from "@/features/plugins/lib/serverPage";
import { McpServersError } from "./mcp_parts/McpServersStates";
import { McpToolChangeBanner } from "./mcp_parts/McpToolChangeBanner";
import { ServerAside } from "./server_parts/ServerAside";
import { ServerHero } from "./server_parts/ServerHero";
import { ServerTools } from "./server_parts/ServerTools";

/**
 * One MCP server's page (`/plugins/mcp/:serverId`, plan 51), opened from its
 * Browse card or its Installed row: who it is and the one thing to do, a
 * tool change waiting for review, what it does, its tools (a switch each
 * once added), and beside them its status, how it connects, what keeps it
 * safe and Remove. A catalogue server the user has not added shows the same
 * page with Add in place of the status.
 */
export default function McpServerPage({
  serverId,
  pmcp,
  onBack,
}: {
  serverId: string;
  pmcp: PluginsMcp;
  onBack: () => void;
}) {
  const { mcp } = pmcp;
  const model = useMemo(
    () => (mcp.data ? serverPageModel(serverId, mcp.data.servers, mcp.data.catalogue) : null),
    [serverId, mcp.data],
  );

  if (!mcp.data) {
    return mcp.loading ? (
      <div aria-busy="true" aria-label="Loading the server" className="space-y-4">
        <div className="h-14 w-14 animate-pulse rounded-2xl bg-muted" />
        <div className="h-4 w-48 animate-pulse rounded bg-muted" />
        <div className="h-3 w-72 animate-pulse rounded bg-muted/70" />
      </div>
    ) : (
      <McpServersError onRetry={mcp.retry} />
    );
  }

  if (!model) {
    return (
      <div className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center">
        <p className="text-sm font-semibold text-foreground">This server isn&apos;t here</p>
        <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">
          It isn&apos;t one of your servers or in the catalogue. It may have been removed.
        </p>
        <Button type="button" onClick={onBack} className="mt-4 h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold">
          <Search aria-hidden />
          Back to Plugins
        </Button>
      </div>
    );
  }

  const { server, entry } = model;
  const busy = server ? mcp.isBusy(server.id) : pmcp.catalogueAdd.addingId === entry?.id;
  const connecting = pmcp.isConnecting(server?.id ?? entry?.id ?? "");

  return (
    <div className="space-y-8">
      <ServerHero
        model={model}
        busy={busy}
        connecting={connecting}
        actions={{
          onAdd: () => {
            if (entry) pmcp.addEntry(entry);
          },
          onKey: () => {
            if (entry) pmcp.setDialog({ kind: "key", entry, server });
          },
          onTest: () => {
            if (server) pmcp.test(server);
          },
          onConnect: () => {
            if (server) pmcp.connect(server);
          },
          onEdit: () => {
            if (server) pmcp.setDialog({ kind: "edit", server });
          },
          onSetEnabled: (enabled) => {
            if (server) void mcp.setEnabled(server, enabled);
          },
          onRemove: () => {
            if (server) pmcp.setRemoving(server);
          },
        }}
      />

      {server?.pendingToolChange ? (
        <McpToolChangeBanner
          change={server.pendingToolChange}
          busy={busy}
          onAccept={() => void mcp.acceptToolChange(server)}
          onKeepDisabled={() => void mcp.setEnabled(server, false)}
        />
      ) : null}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-8">
          <InfoCard title="Overview" className="[&>div:last-child]:mt-3">
            <div className="space-y-3 text-[14px] leading-relaxed text-foreground/90">
              <p>{model.description}</p>
              {(server?.webSearch ?? entry?.webSearch) ? (
                <p className="flex items-center gap-1.5 text-muted-foreground">
                  <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  It searches the web: its results get source citations in answers.
                </p>
              ) : null}
              <p className="text-muted-foreground">
                {model.need === "sign_in"
                  ? `You sign in with ${model.name} once; agents then act as you, with the access you grant there.`
                  : model.need === "key"
                    ? `It needs your own API key. The key is stored encrypted and sent only to this server.`
                    : `No account needed${entry?.key?.optional ? " (a key raises its limits)" : ""}.`}{" "}
                You choose which agents may use it on each agent&apos;s page.
              </p>
            </div>
          </InfoCard>
          <ServerTools
            model={model}
            onSetToolEnabled={(toolName, on) => {
              if (server) mcp.setToolEnabled(server, toolName, on);
            }}
          />
        </div>
        <ServerAside
          model={model}
          busy={busy}
          onSetEnabled={(enabled) => {
            if (server) void mcp.setEnabled(server, enabled);
          }}
          onRemove={() => {
            if (server) pmcp.setRemoving(server);
          }}
        />
      </div>
    </div>
  );
}
