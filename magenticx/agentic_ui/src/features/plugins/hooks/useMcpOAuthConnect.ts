import { useCallback, useEffect, useRef, useState } from "react";
import { i18n } from "@/shared/lib/i18n";
import { useSearchParams } from "react-router-dom";

import { startMcpOAuth } from "@/shared/lib/api";
import { toast } from "@/shared/hooks/use-toast";
import { useStepUp } from "@/shared/hooks/useStepUp";
import {
  PopupRedirectedError,
  isQuietPopupOutcome,
  openAuthPopup,
  waitForPopupMessage,
} from "@/shared/lib/popupAuth";
import { toastError } from "@/shared/lib/toast";
import type { ConnectorAccess, McpServer } from "@/shared/lib/types";

/** The OAuth popup's window name. */
const OAUTH_WINDOW = "magenticx-mcp-oauth";

/** The friendly line for an OAuth failure the callback reported. */
const OAUTH_ERROR_TEXT: Record<string, "oauth.errors.access_denied" | "oauth.errors.account_mismatch" | "oauth.errors.permissions_missing" | "oauth.errors.state_mismatch" | "oauth.errors.token_exchange_failed"> = {
  access_denied: "oauth.errors.access_denied",
  account_mismatch: "oauth.errors.account_mismatch",
  permissions_missing: "oauth.errors.permissions_missing",
  state_mismatch: "oauth.errors.state_mismatch",
  token_exchange_failed: "oauth.errors.token_exchange_failed",
};

type Pending = { serverId: string | null; serverName: string };

/**
 * Connect (or reconnect) an MCP server with OAuth (plan 46 §4.4).
 *
 * The click opens an empty popup at once — a popup opened after a request
 * has come back is blocked — then (optionally) adds the server, asks the
 * bridge for the provider's authorize URL and sends the popup there. The
 * provider returns to the bridge's callback, which ends on
 * `/mcp-oauth-done.html`; that page answers `{type: "magenticx:mcp-oauth",
 * server_id, ok, error_code}` (see shared/lib/popupAuth). The list is then
 * refetched for the new state.
 *
 * When the bridge first wants the fresh sign-in (`step_up_required`), that
 * popup comes first and the provider's page opens after it — in a second
 * popup if the browser allows one, else in this window, returning to
 * `/plugins?tab=installed&oauth=done|failed`, which this hook reads back.
 */
export function useMcpOAuthConnect({
  userId,
  onSettled,
  onConnected,
}: {
  userId: string | null;
  /** Refetch what the connection changed (the list, the JSON view). */
  onSettled: () => void;
  /** The sign-in completed. True when the caller says so itself, in place of the toast. */
  onConnected?: (server: McpServer) => boolean;
}) {
  const [pending, setPending] = useState<Pending | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);
  const stepUp = useStepUp();
  const onSettledRef = useRef(onSettled);
  const onConnectedRef = useRef(onConnected);
  useEffect(() => {
    onSettledRef.current = onSettled;
    onConnectedRef.current = onConnected;
  }, [onSettled, onConnected]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // The return leg of a full-page connection.
  const [params, setParams] = useSearchParams();
  const outcome = params.get("oauth");
  useEffect(() => {
    if (outcome !== "done" && outcome !== "failed") return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("oauth");
        return next;
      },
      { replace: true },
    );
    toast(
      outcome === "done"
        ? { title: i18n.t("plugins:oauth.connected"), description: i18n.t("plugins:oauth.connectedBody") }
        : {
            title: i18n.t("plugins:oauth.incomplete"),
            description: i18n.t("plugins:oauth.incompleteBody"),
            variant: "destructive",
          },
    );
    onSettledRef.current();
  }, [outcome, setParams]);

  /** Ask for the authorize URL, passing through the fresh sign-in if the bridge wants it. */
  const authorizeUrl = useCallback(
    async (serverId: string, popup: boolean, access?: ConnectorAccess, switchAccount?: boolean): Promise<string> => {
      if (!userId) throw new Error(i18n.t("plugins:errors.notSignedIn"));
      return stepUp.run(() => startMcpOAuth(userId, serverId, { popup, ...(access ? { access } : {}), ...(switchAccount ? { switchAccount } : {}) }));
    },
    [userId, stepUp],
  );

  const connect = useCallback(
    async ({
      server,
      add,
      access,
      switchAccount,
      secretsWindow,
    }: {
      /** The server to connect; or `add` it first (a new server whose test asked for OAuth). */
      server?: McpServer;
      add?: () => Promise<McpServer>;
      /** What to allow, for a connector that offers the choice; left out, it stays as it was. */
      access?: ConnectorAccess;
      /** Sign in as somebody else; without it only the connected account is taken back. */
      switchAccount?: boolean;
      /** The fresh-sign-in window is open; when it is not, that sign-in comes first. */
      secretsWindow: boolean;
    }) => {
      // A ref, not the state: a double click lands before the next render.
      if (!userId || runningRef.current) return;
      runningRef.current = true;
      setPending({ serverId: server?.id ?? null, serverName: server?.name ?? "the server" });
      const controller = new AbortController();
      abortRef.current = controller;
      let popup: Window | null = null;
      let target: McpServer | null = server ?? null;
      try {
        if (secretsWindow) {
          // Inside the click: an empty popup now, its address once we know it.
          popup = openAuthPopup("about:blank", OAUTH_WINDOW);
        } else {
          // The fresh sign-in takes this click's popup; the provider's page
          // then gets a second one if the browser allows, else this window.
          await stepUp.confirm();
          popup = openAuthPopup("about:blank", OAUTH_WINDOW);
        }
        if (!target && add) {
          target = await add();
          onSettledRef.current();
        }
        if (!target) return;
        setPending({ serverId: target.id, serverName: target.name });

        const url = await authorizeUrl(target.id, popup !== null, access, switchAccount);
        if (popup === null) {
          window.location.assign(url);
          throw new PopupRedirectedError();
        }
        popup.location.href = url;

        const serverId = target.id;
        const answer = await waitForPopupMessage({
          type: "magenticx:mcp-oauth",
          accept: (data) =>
            data.server_id === serverId && typeof data.ok === "boolean"
              ? {
                  ok: data.ok,
                  errorCode: typeof data.error_code === "string" ? data.error_code : null,
                }
              : null,
          signal: controller.signal,
        });
        if (answer.ok) {
          if (!onConnectedRef.current?.(target)) {
            toast({
              title: i18n.t("plugins:oauth.connectedTo", { name: target.name }),
              description: i18n.t("plugins:oauth.connectedToBody"),
            });
          }
        } else {
          toast({
            title: i18n.t("plugins:oauth.connectFailed", { name: target.name }),
            description:
              (answer.errorCode && OAUTH_ERROR_TEXT[answer.errorCode]
                ? i18n.t(`plugins:${OAUTH_ERROR_TEXT[answer.errorCode]}`)
                : null) || i18n.t("plugins:oauth.errors.generic"),
            variant: "destructive",
          });
        }
      } catch (error) {
        if (!isQuietPopupOutcome(error)) {
          toastError(
            toast,
            target?.name
              ? i18n.t("plugins:oauth.connectFailed", { name: target.name })
              : i18n.t("plugins:oauth.connectFailedServer"),
            error,
          );
        }
        try {
          popup?.close();
        } catch {
          // Already gone.
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        runningRef.current = false;
        setPending(null);
        onSettledRef.current();
      }
    },
    [userId, authorizeUrl, stepUp],
  );

  /** Stop waiting (the user closed the popup or changed their mind). */
  const cancel = useCallback(() => {
    abortRef.current?.abort();
    stepUp.cancel();
  }, [stepUp]);

  return {
    connect,
    /** The connection in progress, for the notice and the row's spinner. */
    pending,
    /** The fresh sign-in this connection is waiting on, if any. */
    stepUpPending: stepUp.pending,
    cancel,
  };
}
