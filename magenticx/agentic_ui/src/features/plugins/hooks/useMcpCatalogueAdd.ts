import { useCallback, useState } from "react";

import { addMcpServer, updateMcpServer } from "@/shared/lib/api";
import { toast } from "@/shared/hooks/use-toast";
import { useStepUp } from "@/shared/hooks/useStepUp";
import { isQuietPopupOutcome } from "@/shared/lib/popupAuth";
import { toastError } from "@/shared/lib/toast";
import type { McpCatalogueEntry, McpServer } from "@/shared/lib/types";

/**
 * Add a server from the catalogue (plan 46): a built-in or keyless vendor
 * server in one step; one that takes a key, with that key saved straight
 * after (the add itself carries only the catalogue id). OAuth vendors go
 * through `useMcpOAuthConnect` instead, which adds and connects in one click.
 *
 * The key is a write-only value: taken from the caller for this one request,
 * behind the fresh sign-in when the window is closed, never kept here.
 */
export function useMcpCatalogueAdd({
  userId,
  secretsWindow,
  onAdded,
}: {
  userId: string | null;
  secretsWindow: boolean;
  onAdded: (server: McpServer) => void;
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
          title: `${server.name} added`,
          description: "Its tools are off on every agent: switch them on in an agent's Tools tab.",
        });
        onAdded(server);
      } catch (error) {
        if (!isQuietPopupOutcome(error)) toastError(toast, `Could not add ${entry.name}`, error);
      } finally {
        setAddingId(null);
      }
    },
    [userId, addingId, secretsWindow, stepUp, onAdded],
  );

  /** Only the add (an OAuth vendor, connected straight after by useMcpOAuthConnect); throws on failure. */
  const addOnly = useCallback(
    (entry: McpCatalogueEntry): Promise<McpServer> => {
      if (!userId) return Promise.reject(new Error("Not signed in."));
      return addMcpServer(userId, { catalogueId: entry.id });
    },
    [userId],
  );

  return {
    add,
    addOnly,
    /** The catalogue entry being added, if any. */
    addingId,
    stepUp: { pending: stepUp.pending, cancel: stepUp.cancel },
  };
}
