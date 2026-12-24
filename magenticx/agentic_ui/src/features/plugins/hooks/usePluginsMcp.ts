import { useCallback, useState } from "react";
import { i18n } from "@/shared/lib/i18n";

import { toast } from "@/shared/hooks/use-toast";
import { useStepUpReturn } from "@/shared/hooks/useStepUp";
import { isConnectorEntry } from "@/shared/lib/connectors";
import type { ConnectorAccess, McpCatalogueEntry, McpDuplicate, McpServer } from "@/shared/lib/types";
import { useMcpCatalogueAdd } from "@/features/plugins/hooks/useMcpCatalogueAdd";
import { useMcpOAuthConnect } from "@/features/plugins/hooks/useMcpOAuthConnect";
import { useMcpServers } from "@/features/plugins/hooks/useMcpServers";
import { testErrorText, toolSummary } from "@/features/plugins/lib/mcpServers";

/** The MCP dialog the Plugins page has open, if any. */
export type McpDialog =
  | { kind: "new" }
  | { kind: "edit"; server: McpServer }
  | { kind: "key"; entry: McpCatalogueEntry; server: McpServer | null }
  /** A connector's Connect: what it will do, before the provider's own sign-in. */
  | { kind: "connect"; entry: McpCatalogueEntry }
  | { kind: "duplicate"; duplicate: McpDuplicate };

/**
 * Everything the Plugins page does with MCP servers (plan 51), in one place,
 * so Browse, Installed and a server's page share one list, one sign-in in
 * flight and one set of dialogs: the user's servers and their writes
 * (`useMcpServers`), adding from the catalogue (`useMcpCatalogueAdd`), OAuth
 * connections (`useMcpOAuthConnect`), and which dialog is open.
 */
export function usePluginsMcp(userId: string | null) {
  const mcp = useMcpServers(userId);
  const { refresh } = mcp;
  const secretsWindow = mcp.data?.secretsWindow ?? false;
  const oauth = useMcpOAuthConnect({ userId, onSettled: () => void refresh() });
  const [dialog, setDialog] = useState<McpDialog | null>(null);
  const [removing, setRemoving] = useState<McpServer | null>(null);
  const showDuplicate = useCallback((duplicate: McpDuplicate) => setDialog({ kind: "duplicate", duplicate }), []);
  const catalogueAdd = useMcpCatalogueAdd({
    userId,
    secretsWindow,
    onAdded: (server) => {
      mcp.upsert(server);
      setDialog(null);
    },
    onDuplicate: showDuplicate,
  });

  // Back from a full-page fresh sign-in (popups were blocked).
  useStepUpReturn(
    useCallback(
      (ok: boolean) => {
        toast(
          ok
            ? {
                title: i18n.t("plugins:reauth.done"),
                description: i18n.t("plugins:reauth.doneBody"),
              }
            : {
                title: i18n.t("plugins:reauth.failed"),
                description: i18n.t("plugins:reauth.failedBody"),
                variant: "destructive",
              },
        );
        void refresh();
      },
      [refresh],
    ),
  );

  /** A catalogue server's Add: at once when free, through its key or its sign-in otherwise. */
  const addEntry = useCallback(
    (entry: McpCatalogueEntry) => {
      if (entry.addedByUrl && entry.addedServerId) {
        showDuplicate({
          message: i18n.t("plugins:duplicate.byUrl", { name: entry.name }),
          existingServerId: entry.addedServerId,
          existingKind: "remote",
          name: entry.name,
          catalogueId: entry.id,
        });
        return;
      }
      if (entry.added || !entry.available) return;
      if (isConnectorEntry(entry)) {
        setDialog({ kind: "connect", entry });
        return;
      }
      if (entry.authType === "token" && !entry.key?.optional) {
        setDialog({ kind: "key", entry, server: null });
        return;
      }
      void catalogueAdd.add(entry);
    },
    [catalogueAdd, showDuplicate],
  );

  /** Continue in the Connect dialog: add the connector and open the provider's sign-in, in the same click. */
  const connectEntry = useCallback(
    (entry: McpCatalogueEntry, access?: ConnectorAccess) => {
      setDialog(null);
      void oauth.connect({ add: () => catalogueAdd.addOnly(entry), access, secretsWindow });
    },
    [oauth, catalogueAdd, secretsWindow],
  );

  /** Test a saved server; the answer is a toast and the list is refetched. */
  const test = useCallback(
    (server: McpServer) =>
      void mcp.test(server).then((result) => {
        if (!result) return;
        toast(
          result.ok
            ? {
                title: i18n.t("plugins:test.answered", { name: server.name }),
                description: result.tools.length
                  ? i18n.t("plugins:test.found", { tools: toolSummary(result.tools) })
                  : i18n.t("plugins:test.noTools"),
              }
            : {
                title: i18n.t("plugins:test.failed", { name: server.name }),
                description: testErrorText(result.errorCode),
                variant: "destructive",
              },
        );
      }),
    [mcp],
  );

  const connect = useCallback(
    (server: McpServer, access?: ConnectorAccess, switchAccount?: boolean) =>
      void oauth.connect({ server, access, switchAccount, secretsWindow }),
    [oauth, secretsWindow],
  );

  return {
    userId,
    mcp,
    oauth,
    catalogueAdd,
    secretsWindow,
    dialog,
    setDialog,
    removing,
    setRemoving,
    addEntry,
    connectEntry,
    test,
    connect,
    /** Whether this server's (or entry's) OAuth sign-in is running. */
    isConnecting: (id: string) => oauth.pending !== null && oauth.pending.serverId === id,
  };
}

export type PluginsMcp = ReturnType<typeof usePluginsMcp>;
