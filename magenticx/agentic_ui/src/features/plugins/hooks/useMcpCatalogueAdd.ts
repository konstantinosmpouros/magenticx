import { useCallback, useState } from "react";
import { i18n } from "@/shared/lib/i18n";

import { addMcpServer, updateMcpServer } from "@/shared/lib/api";
import { toast } from "@/shared/hooks/use-toast";
import { useStepUp } from "@/shared/hooks/useStepUp";
import { isQuietPopupOutcome } from "@/shared/lib/popupAuth";
import { toastError } from "@/shared/lib/toast";
import type { McpCatalogueEntry, McpDuplicate, McpServer } from "@/shared/lib/types";
import { mcpDuplicateOf } from "@/features/plugins/lib/mcpServers";

/**
 * Add a server from the catalogue (plan 46): a keyless vendor server in one
 * step; one that takes a key, with that key saved straight
 * after (the add itself carries only the catalogue id). OAuth vendors go
 * through `useMcpOAuthConnect` instead, which adds and connects in one click.
 *
 * The key is a write-only value: taken from the caller for this one request,
 * behind the fresh sign-in when the window is closed, never kept here.
 *
 * An add the bridge refuses as a duplicate (`409 mcp_server_duplicate`: the
 * user already has this server, perhaps added by URL) goes to `onDuplicate`
 * instead of a toast, so the dialog can explain it and offer `replace`: the
 * catalogue version in place of the server added by URL, its key and tool
 * choices moved over by the bridge.
 */
export function useMcpCatalogueAdd({
  userId,
  secretsWindow,
  onAdded,
  onDuplicate,
}: {
  userId: string | null;
  secretsWindow: boolean;
  onAdded: (server: McpServer) => void;
  /** The add was refused: the user already has this server. */
  onDuplicate?: (duplicate: McpDuplicate, entry: McpCatalogueEntry) => void;
}) {
  const [addingId, setAddingId] = useState<string | null>(null);
  const stepUp = useStepUp();

  const add = useCallback(
    async (entry: McpCatalogueEntry, key?: string) => {
      if (!userId || addingId) return;
      setAddingId(entry.id);
      try {
        // The sign-in first, inside the click, when a key goes with the add.
        if (key && !secretsWindow) await stepUp.confirm();
        let server = await addMcpServer(userId, { catalogueId: entry.id });
        if (key) {
          const serverId = server.id;
          server = await stepUp.run(() => updateMcpServer(userId, serverId, { authorizationToken: key }));
        }
        toast({
          title: i18n.t("plugins:toasts.added", { name: server.name }),
          description: i18n.t("plugins:toasts.addedBody"),
        });
        onAdded(server);
      } catch (error) {
        const duplicate = mcpDuplicateOf(error);
        if (duplicate && onDuplicate) onDuplicate(duplicate, entry);
        else if (!isQuietPopupOutcome(error)) toastError(toast, i18n.t("plugins:toasts.addFailed", { name: entry.name }), error);
      } finally {
        setAddingId(null);
      }
    },
    [userId, addingId, secretsWindow, stepUp, onAdded, onDuplicate],
  );

  /**
   * Add the catalogue entry in place of the user's server added by URL at its
   * address. The bridge moves the key when it can; the fresh sign-in is asked
   * for when the old server holds one (the bridge says so with a 403).
   */
  const replace = useCallback(
    async (entry: McpCatalogueEntry, replaceServerId: string) => {
      if (!userId || addingId) return;
      setAddingId(entry.id);
      try {
        const server = await stepUp.run(() =>
          addMcpServer(userId, { catalogueId: entry.id, replaceServerId }),
        );
        toast({
          title: i18n.t("plugins:toasts.replaced", { name: server.name }),
          description: server.replaced?.keyRequired
            ? i18n.t("plugins:toasts.replacedKeyRequired")
            : i18n.t("plugins:toasts.replacedBody"),
        });
        onAdded(server);
      } catch (error) {
        if (!isQuietPopupOutcome(error)) toastError(toast, i18n.t("plugins:toasts.replaceFailed", { name: entry.name }), error);
      } finally {
        setAddingId(null);
      }
    },
    [userId, addingId, stepUp, onAdded],
  );

  /** Only the add (an OAuth vendor, connected straight after by useMcpOAuthConnect); throws on failure. */
  const addOnly = useCallback(
    (entry: McpCatalogueEntry): Promise<McpServer> => {
      if (!userId) return Promise.reject(new Error(i18n.t("plugins:errors.notSignedIn")));
      return addMcpServer(userId, { catalogueId: entry.id });
    },
    [userId],
  );

  return {
    add,
    addOnly,
    replace,
    /** The catalogue entry being added, if any. */
    addingId,
    stepUp: { pending: stepUp.pending, cancel: stepUp.cancel },
  };
}
