import { useCallback, useState } from "react";

import { toast } from "@/shared/hooks/use-toast";
import { useStepUpReturn } from "@/shared/hooks/useStepUp";
import type { McpCatalogueEntry, McpDuplicate, McpServer } from "@/shared/lib/types";
import { useMcpCatalogueAdd } from "@/features/plugins/hooks/useMcpCatalogueAdd";
import { useMcpOAuthConnect } from "@/features/plugins/hooks/useMcpOAuthConnect";
import { useMcpServers } from "@/features/plugins/hooks/useMcpServers";
import { testErrorText, toolSummary } from "@/features/plugins/lib/mcpServers";

/** The MCP dialog the Plugins page has open, if any. */
export type McpDialog =
  | { kind: "new" }
  | { kind: "edit"; server: McpServer }
  | { kind: "key"; entry: McpCatalogueEntry; server: McpServer | null }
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
            ? { title: "You're signed in again", description: "You can change saved keys for the next 10 minutes." }
            : { title: "The sign-in didn't complete", description: "Saved keys were not changed.", variant: "destructive" },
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
          message: `You already have ${entry.name} (added by URL).`,
          existingServerId: entry.addedServerId,
          existingKind: "remote",
          name: entry.name,
          catalogueId: entry.id,
        });
        return;
      }
      if (entry.added) return;
      if (entry.authType === "oauth") {
        void oauth.connect({ add: () => catalogueAdd.addOnly(entry), secretsWindow });
        return;
      }
      if (entry.authType === "token" && !entry.key?.optional) {
        setDialog({ kind: "key", entry, server: null });
        return;
      }
      void catalogueAdd.add(entry);
    },
    [oauth, catalogueAdd, secretsWindow, showDuplicate],
  );

  /** Test a saved server; the answer is a toast and the list is refetched. */
  const test = useCallback(
    (server: McpServer) =>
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
      }),
    [mcp],
  );

  const connect = useCallback(
    (server: McpServer) => void oauth.connect({ server, secretsWindow }),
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
    test,
    connect,
    /** Whether this server's (or entry's) OAuth sign-in is running. */
    isConnecting: (id: string) => oauth.pending !== null && oauth.pending.serverId === id,
  };
}

export type PluginsMcp = ReturnType<typeof usePluginsMcp>;
