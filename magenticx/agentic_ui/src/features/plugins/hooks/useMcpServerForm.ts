import { useCallback, useEffect, useRef, useState } from "react";
import { i18n } from "@/shared/lib/i18n";

import { addMcpServer, testNewMcpServer, updateMcpServer } from "@/shared/lib/api";
import { toast } from "@/shared/hooks/use-toast";
import { useStepUp } from "@/shared/hooks/useStepUp";
import { isQuietPopupOutcome } from "@/shared/lib/popupAuth";
import { toastError } from "@/shared/lib/toast";
import type {
  McpAddServerBody,
  McpAuthHint,
  McpCustomHeader,
  McpDuplicate,
  McpFormTest,
  McpSecretAction,
  McpServer,
  McpUpdateServerBody,
} from "@/shared/lib/types";
import { looksLikeHttpsUrl, mcpDuplicateOf } from "@/features/plugins/lib/mcpServers";
import { serverHost } from "@/shared/lib/mcpStatus";

const NAME_MAX = 80;

/**
 * The custom-server form (plan 46 §4.4.1): the Claude API's MCP connector
 * fields — Name, URL, Authorization token — and, under Advanced, one custom
 * header. Used to add a server and to edit one.
 *
 * Secrets: the token and the header value are write-only. They live only in
 * this hook's state while the user types, are copied into the one request
 * that sends them, and are cleared the moment Save (or Connect) is pressed —
 * whatever the answer — and with the form when it unmounts. They never enter
 * a query cache, a log, the URL or storage.
 *
 * A test answer of `oauth_required` turns Save into Connect: the server signs
 * users in with OAuth, so the dialog adds it and starts the connection.
 *
 * Adding (plan 51), the URL is enough: leaving the URL field runs `detect`, a
 * test sent with no credential, whose `authHint` picks how the server signs
 * in (`auth`: a sign-in, an API key, or none). The user can still change it.
 * The name may be left empty: the URL's host stands in.
 *
 * "Searches the web" (`webSearch`) is a custom server's own setting: only a
 * web search server's results get source citations in answers. A catalogue
 * server's flag is its entry's, so it is never sent for one.
 */
export function useMcpServerForm({
  userId,
  server,
  secretsWindow,
  onSaved,
  onConnect,
  onDuplicate,
}: {
  userId: string | null;
  /** The server being edited; null to add a custom one. */
  server: McpServer | null;
  /** The fresh-sign-in window is open (a secret write then needs no sign-in first). */
  secretsWindow: boolean;
  onSaved: (server: McpServer) => void;
  /** Add the server and connect it with OAuth (opens the popup inside this click). */
  onConnect: (add: () => Promise<McpServer>) => void;
  /** The add was refused: the user already has a server at this address. */
  onDuplicate?: (duplicate: McpDuplicate) => void;
}) {
  const editing = server !== null;
  const [name, setNameState] = useState(server?.name ?? "");
  const [url, setUrlState] = useState(server?.url ?? "");
  const [token, setTokenState] = useState("");
  // A catalogue server's one key (token or the vendor's header) sits in the token field.
  const [tokenAction, setTokenAction] = useState<McpSecretAction>(
    editing &&
      (server?.authType === "token" || server?.kind === "catalogue") &&
      server.secret?.state === "saved"
      ? "keep"
      : "replace",
  );
  const [headerName, setHeaderNameState] = useState(server?.authHeader ?? "");
  const [headerValue, setHeaderValueState] = useState("");
  const [headerAction, setHeaderAction] = useState<McpSecretAction>(
    editing && server?.kind === "remote" && server.authType === "header" && server.secret?.state === "saved"
      ? "keep"
      : "replace",
  );
  const [advancedOpen, setAdvancedOpen] = useState(server?.authType === "header");
  const [webSearch, setWebSearch] = useState(server?.webSearch ?? false);
  const [test, setTest] = useState<McpFormTest>({ status: "idle" });
  // How a new server signs in: detected from its URL, or the user's choice.
  const [auth, setAuthState] = useState<McpAuthHint | null>(null);
  const [authDetected, setAuthDetected] = useState(false);
  const authDetectedRef = useRef(false);
  const detectedUrl = useRef("");
  const [saving, setSaving] = useState(false);
  const stepUp = useStepUp();
  // A test is about the fields it ran with; a later answer for older fields is dropped.
  const testRun = useRef(0);

  // A changed field makes the last test stale.
  const staleTest = useCallback(() => {
    testRun.current += 1;
    setTest({ status: "idle" });
  }, []);
  const setName = useCallback((value: string) => setNameState(value), []);
  const setUrl = useCallback(
    (value: string) => {
      setUrlState(value);
      staleTest();
      // A detected sign-in belonged to the old address; a chosen one stays.
      if (authDetectedRef.current) {
        authDetectedRef.current = false;
        setAuthState(null);
        setAuthDetected(false);
      }
    },
    [staleTest],
  );
  const setAuth = useCallback(
    (value: McpAuthHint) => {
      setAuthState(value);
      authDetectedRef.current = false;
      setAuthDetected(false);
      staleTest();
    },
    [staleTest],
  );
  const setToken = useCallback(
    (value: string) => {
      setTokenState(value);
      staleTest();
    },
    [staleTest],
  );
  const setHeaderName = useCallback(
    (value: string) => {
      setHeaderNameState(value);
      staleTest();
    },
    [staleTest],
  );
  const setHeaderValue = useCallback(
    (value: string) => {
      setHeaderValueState(value);
      staleTest();
    },
    [staleTest],
  );

  // Belt and braces: the values go with the state on unmount, and a pending
  // test answer for a closed form is dropped.
  useEffect(
    () => () => {
      testRun.current += 1;
    },
    [],
  );

  const clearSecrets = useCallback(() => {
    setTokenState("");
    setHeaderValueState("");
  }, []);

  const trimmedUrl = url.trim();
  // An empty name on a new server: the address's host, without a leading "mcp.".
  const trimmedName =
    name.trim() || (editing ? "" : (serverHost(trimmedUrl)?.replace(/^(mcp|www)\./, "") ?? ""));
  const nameError =
    trimmedName.length > NAME_MAX ? i18n.t("plugins:form.nameTooLong", { max: NAME_MAX }) : null;
  const urlHint =
    trimmedUrl && !looksLikeHttpsUrl(trimmedUrl)
      ? i18n.t("plugins:form.urlHint")
      : null;
  const headerError =
    headerAction === "replace" && headerValue && !headerName.trim()
      ? i18n.t("plugins:form.headerNameMissing")
      : null;

  // The URL is the server's identity for a custom server; a catalogue
  // server's URL is the vendor's and is not edited here.
  const needsUrl = !editing || server?.kind === "remote";
  const ready =
    Boolean(trimmedName && (!needsUrl || trimmedUrl)) &&
    (editing || auth !== "key" || Boolean(token) || Boolean(headerName.trim() && headerValue)) &&
    !nameError &&
    !headerError &&
    !saving &&
    test.status !== "running";
  // Only a new server turns Save into Connect; a saved one connects from its row and Details.
  const connectMode =
    !editing &&
    (auth === "oauth" || (auth === null && test.status === "done" && test.result.errorCode === "oauth_required"));
  // With "None" chosen, a typed key is not sent.
  const sendsKey = editing || auth !== "none";

  /** Test the server as the form describes it (before it is saved). */
  const runTest = useCallback(() => {
    if (!userId || !trimmedUrl) return;
    const run = ++testRun.current;
    const body: Extract<McpAddServerBody, { url: string }> = {
      name: trimmedName || "server",
      url: trimmedUrl,
      ...(tokenAction === "replace" && token ? { authorizationToken: token } : {}),
      ...(headerAction === "replace" && headerName.trim() && headerValue
        ? { customHeader: { name: headerName.trim(), value: headerValue } }
        : {}),
    };
    setTest({ status: "running" });
    stepUp
      .run(() => testNewMcpServer(userId, body))
      .then((result) => {
        if (run === testRun.current) setTest({ status: "done", result });
      })
      .catch((error: unknown) => {
        if (run !== testRun.current) return;
        if (isQuietPopupOutcome(error)) {
          setTest({ status: "idle" });
          return;
        }
        setTest({
          status: "failed",
          message: error instanceof Error ? error.message : i18n.t("plugins:form.testCouldNotRun"),
        });
      });
  }, [userId, trimmedName, trimmedUrl, token, tokenAction, headerName, headerValue, headerAction, stepUp]);

  /**
   * How a new server at the URL signs in: a test with no credential, whose
   * hint sets `auth` (once per address; the user's own choice is kept).
   */
  const detect = useCallback(() => {
    if (!userId || editing || !looksLikeHttpsUrl(trimmedUrl) || detectedUrl.current === trimmedUrl) return;
    detectedUrl.current = trimmedUrl;
    const run = ++testRun.current;
    setTest({ status: "running" });
    testNewMcpServer(userId, { name: trimmedName || "server", url: trimmedUrl })
      .then((result) => {
        if (run !== testRun.current) return;
        setTest({ status: "done", result });
        // The hint fills in a choice not made yet; the user's own choice stays.
        if (result.authHint && (auth === null || authDetectedRef.current)) {
          authDetectedRef.current = true;
          setAuthState(result.authHint);
          setAuthDetected(true);
        }
      })
      .catch((error: unknown) => {
        if (run !== testRun.current) return;
        detectedUrl.current = "";
        setTest({
          status: "failed",
          message: error instanceof Error ? error.message : i18n.t("plugins:form.checkCouldNotRun"),
        });
      });
  }, [userId, editing, trimmedUrl, trimmedName, auth]);

  /** Save (or, in connect mode, add then connect). Clears the secret fields at once. */
  const submit = useCallback(() => {
    if (!userId || !ready) return;
    // The values leave the form here: into this request's closure only.
    const tokenValue = sendsKey && tokenAction === "replace" && token ? token : undefined;
    const header: McpCustomHeader | undefined =
      sendsKey && headerAction === "replace" && headerName.trim() && headerValue
        ? { name: headerName.trim(), value: headerValue }
        : undefined;
    clearSecrets();

    if (!server) {
      const body: McpAddServerBody = {
        name: trimmedName,
        url: trimmedUrl,
        ...(tokenValue ? { authorizationToken: tokenValue } : {}),
        ...(header ? { customHeader: header } : {}),
        // Off is the bridge's default: only a "yes" travels.
        ...(webSearch ? { webSearch: true } : {}),
      };
      const carriesSecret = Boolean(tokenValue || header);
      if (connectMode && !carriesSecret) {
        onConnect(() => addMcpServer(userId, body));
        return;
      }
      setSaving(true);
      stepUp
        .run(() => addMcpServer(userId, body), { required: carriesSecret && !secretsWindow })
        .then((saved) => {
          toast({
            title: i18n.t("plugins:toasts.added", { name: saved.name }),
            description: i18n.t("plugins:toasts.addedBody"),
          });
          onSaved(saved);
        })
        .catch((error: unknown) => {
          const duplicate = mcpDuplicateOf(error);
          if (duplicate && onDuplicate) onDuplicate(duplicate);
          else if (!isQuietPopupOutcome(error)) toastError(toast, i18n.t("plugins:toasts.addFailed", { name: trimmedName }), error);
        })
        .finally(() => setSaving(false));
      return;
    }

    const patch: McpUpdateServerBody = {};
    if (trimmedName !== server.name) patch.name = trimmedName;
    if (server.kind === "remote" && trimmedUrl !== (server.url ?? "")) patch.url = trimmedUrl;
    if (server.kind === "remote" && webSearch !== server.webSearch) patch.webSearch = webSearch;
    if (tokenValue) patch.authorizationToken = tokenValue;
    else if (tokenAction === "clear") patch.authorizationToken = null;
    if (header) patch.customHeader = header;
    else if (headerAction === "clear") patch.customHeader = null;
    if (Object.keys(patch).length === 0) {
      onSaved(server);
      return;
    }
    const changesSecret = "authorizationToken" in patch || "customHeader" in patch;
    setSaving(true);
    stepUp
      .run(() => updateMcpServer(userId, server.id, patch), {
        required: changesSecret && !secretsWindow,
      })
      .then((saved) => {
        toast({ title: i18n.t("plugins:toasts.saved", { name: saved.name }) });
        onSaved(saved);
      })
      .catch((error: unknown) => {
        if (!isQuietPopupOutcome(error)) toastError(toast, i18n.t("plugins:toasts.saveFailed", { name: server.name }), error);
      })
      .finally(() => setSaving(false));
  }, [
    userId,
    ready,
    server,
    trimmedName,
    trimmedUrl,
    token,
    tokenAction,
    headerName,
    headerValue,
    headerAction,
    webSearch,
    connectMode,
    sendsKey,
    secretsWindow,
    stepUp,
    onSaved,
    onConnect,
    onDuplicate,
    clearSecrets,
  ]);

  return {
    editing,
    fields: { name, url, token, headerName, headerValue },
    setName,
    setUrl,
    setToken,
    setHeaderName,
    setHeaderValue,
    tokenAction,
    setTokenAction: (action: McpSecretAction) => {
      setTokenAction(action);
      if (action !== "replace") setTokenState("");
      staleTest();
    },
    headerAction,
    setHeaderAction: (action: McpSecretAction) => {
      setHeaderAction(action);
      if (action !== "replace") setHeaderValueState("");
      staleTest();
    },
    auth,
    setAuth,
    authDetected,
    detect,
    advancedOpen,
    setAdvancedOpen,
    webSearch,
    setWebSearch,
    errors: { name: nameError, header: headerError },
    urlHint,
    test,
    runTest,
    canTest: Boolean(trimmedUrl) && test.status !== "running" && !saving,
    ready,
    saving,
    connectMode,
    submit,
    stepUp: { pending: stepUp.pending, cancel: stepUp.cancel },
  };
}
