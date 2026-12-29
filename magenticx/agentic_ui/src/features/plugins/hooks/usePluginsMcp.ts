import { useCallback, useState } from "react";
import { i18n } from "@/shared/lib/i18n";

import { toast } from "@/shared/hooks/use-toast";
import { useStepUpReturn } from "@/shared/hooks/useStepUp";
import { entrySignsIn } from "@/shared/lib/connectors";
import type { ConnectorAccess, McpCatalogueEntry, McpDuplicate, McpServer } from "@/shared/lib/types";
import { useMcpCatalogueAdd } from "@/features/plugins/hooks/useMcpCatalogueAdd";
import { useMcpOAuthConnect } from "@/features/plugins/hooks/useMcpOAuthConnect";
import { useMcpServers } from "@/features/plugins/hooks/useMcpServers";
import { serverAttention, testErrorText, toolSummary } from "@/features/plugins/lib/mcpServers";

/** The connector dialog the Plugins page has open, if any. */
export type McpDialog =
  | { kind: "new" }
  | { kind: "edit"; server: McpServer }
  | { kind: "key"; entry: McpCatalogueEntry; server: McpServer | null }
  /** Connect with an account: what it will do, before the provider's own sign-in. */
  | { kind: "connect"; entry: McpCatalogueEntry }
  /** Signed in, and one step is left: which repositories it may see (GitHub). */
  | { kind: "repositories"; entry: McpCatalogueEntry; url: string }
  | { kind: "duplicate"; duplicate: McpDuplicate };

/**
 * Everything the Plugins page does with connectors (plans 51 and 58), in one
 * place, so the list and a connector's page share one list, one sign-in in
 * flight and one set of dialogs: the user's connectors and their writes
 * (`useMcpServers`), adding from the catalogue (`useMcpCatalogueAdd`), OAuth
 * connections (`useMcpOAuthConnect`), and which dialog is open.
 */
export function usePluginsMcp(userId: string | null) {
  const mcp = useMcpServers(userId);
  const { refresh } = mcp;
  const secretsWindow = mcp.data?.secretsWindow ?? false;
  const [dialog, setDialog] = useState<McpDialog | null>(null);
  const oauth = useMcpOAuthConnect({
    userId,
    onSettled: () => void refresh(),
    onConnected: (server) => {
      const entry = mcp.data?.catalogue.find((row) => row.id === server.catalogueId);
      if (!entry?.repositoriesUrl) return false;
      setDialog({ kind: "repositories", entry, url: entry.repositoriesUrl });
      return true;
    },
  });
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

  /** A catalogue connector's Add: at once when free, through its key or its sign-in otherwise. */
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
      if (entrySignsIn(entry)) {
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

  /**
   * The one thing a connector that needs the user asks for: a sign-in, its
   * key, or a test. False when the answer is on its page (a tool change to
   * review, an address that is refused).
   */
  const settle = useCallback(
    (server: McpServer): boolean => {
      const attention = serverAttention(server);
      if (attention === "untested") {
        test(server);
        return true;
      }
      if (attention !== "sign_in") return false;
      if (server.authType === "oauth") {
        connect(server);
        return true;
      }
      const entry = mcp.data?.catalogue.find((row) => row.id === server.catalogueId);
      setDialog(entry ? { kind: "key", entry, server } : { kind: "edit", server });
      return true;
    },
    [connect, mcp.data, test],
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
    settle,
    /** Whether this server's (or entry's) OAuth sign-in is running. */
    isConnecting: (id: string) => oauth.pending !== null && oauth.pending.serverId === id,
  };
}

export type PluginsMcp = ReturnType<typeof usePluginsMcp>;
