/**
 * Authentication and multi-account session API.
 *
 * Covers single sign-on through the bridge's identity providers (Microsoft
 * Entra and any OpenID Connect IdP, several at once) — the only way in —,
 * session read/refresh/logout, the per-browser account switcher, the sign-in
 * methods linked to one account, and the devices it is signed in on.
 */
import type { AccountChoice, AccountList, AuthConfig, AuthResponse, DeviceSessions, SignInMethods } from "../types";
import { ApiError, requestJson, requestVoid } from "../http";
import {
  AccountChoiceSchema,
  AccountListSchema,
  AuthConfigSchema,
  DeviceSessionsSchema,
  SignInLinkStartSchema,
  SignInMethodsSchema,
} from "../schemas";
import { isSessionEndedStatus, sessionRetryDelay, waitForSessionRetry } from "../sessionRefresh";
import { normalizeAuthResponse } from "../utils";
import { AUTH_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

// Get current session info (used for session restoration and auth checks). A 401
// here is an expected "not signed in" answer, not an event-worthy expiry.
async function getSessionMe(): Promise<AuthResponse> {
  const data = await requestJson(`${AUTH_BASE_PATH}/session`, {
    emitOn401: false,
    // restoreSession() owns the 401→refresh fallback here; don't double-refresh.
    skipAuthRetry: true,
    fallbackMessage: i18n.t("common:errors.api.failedFetchCurrentSession"),
  });
  return normalizeAuthResponse(data);
}

/**
 * Restore the session: read the current one, and on a 401 trade the refresh
 * cookie for a new pair.
 *
 * Resolves `null` only when the bridge ANSWERED that there is no session (a 401
 * on `/session`, then a 401/403 on the refresh). When it could not tell — offline,
 * a 5xx, a 429 — this throws instead, so the caller can retry rather than treat a
 * network blip as a sign-out. Swallowing those as `null` used to send a user
 * with a perfectly valid refresh cookie to the login screen.
 */
export async function restoreSession(): Promise<AuthResponse | null> {
  try {
    return await getSessionMe();
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) {
      throw error;
    }
  }

  try {
    return await refreshSession(false);
  } catch (error) {
    if (error instanceof ApiError && isSessionEndedStatus(error.status)) {
      return null;
    }
    throw error;
  }
}

/**
 * `restoreSession`, retried until the bridge gives an answer either way.
 *
 * The page-load paths need this because they run at the worst moment: a tab
 * restored at browser start, or the login page reached straight after waking
 * from sleep, fires before the network is back. Waits back off to 30s and are
 * cut short by an `online` event or the tab becoming visible.
 *
 * @param opts.signal stops the retries (rejects with `AbortError`), e.g. on unmount.
 * @param opts.onUnreachable called once, after the first attempt that got no
 *   answer, so the caller can say why it is still waiting.
 */
export async function restoreSessionWhenReachable(
  opts: { signal?: AbortSignal; onUnreachable?: () => void } = {},
): Promise<AuthResponse | null> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await restoreSession();
    } catch {
      if (attempt === 0) opts.onUnreachable?.();
      await waitForSessionRetry(sessionRetryDelay(attempt), opts.signal);
    }
  }
}

// Refresh user session
export async function refreshSession(emitOnUnauthorized: boolean = true): Promise<AuthResponse> {
  const data = await requestJson(`${AUTH_BASE_PATH}/session/refresh`, {
    method: "POST",
    csrf: true,
    emitOn401: emitOnUnauthorized,
    // This IS the refresh — a 401 means the refresh token is dead; never recurse.
    skipAuthRetry: true,
    fallbackMessage: i18n.t("common:errors.api.failedRefreshSession"),
  });
  return normalizeAuthResponse(data);
}

// Logout user session. A 401 means the session was already gone — treat it as a
// successful logout rather than an error, and do not emit an unauthorized event.
export async function logoutSession(): Promise<void> {
  await requestVoid(`${AUTH_BASE_PATH}/logout`, {
    method: "POST",
    csrf: true,
    ignoreStatuses: [401],
    fallbackMessage: i18n.t("common:errors.api.failedLogout"),
  });
}

// --- multi-account ---------------------------------------------------------
// The accounts this browser can switch between. A 404 means the feature is
// disabled server-side, and a 401 means "not signed in" — both are answers, not
// errors, so neither should surface a toast or trigger a refresh.
export async function getAccounts(): Promise<AccountList> {
  const data = await requestJson(`${AUTH_BASE_PATH}/accounts`, {
    schema: AccountListSchema,
    emitOn401: false,
    skipAuthRetry: true,
    fallbackMessage: i18n.t("common:errors.api.failedLoadAccounts"),
  });
  return data;
}

// Promote a parked account to active. On success every session cookie has been
// replaced, so the caller MUST re-bootstrap: the previous account's data is no
// longer what the server will return.
export async function switchAccount(userId: string): Promise<AuthResponse> {
  const data = await requestJson(`${AUTH_BASE_PATH}/accounts/switch`, {
    method: "POST",
    body: { user_id: userId },
    csrf: true,
    // A 401/409 here is a dead or missing parked session — a real answer that the
    // caller renders, never a reason to retry as the account we just left.
    emitOn401: false,
    skipAuthRetry: true,
    errorMessages: {
      409: i18n.t("common:errors.api.accountNoLongerSignedPlease"),
      429: i18n.t("common:errors.api.tooManySwitchesWaitMoment"),
    },
    fallbackMessage: i18n.t("common:errors.api.failedSwitchAccounts"),
  });
  return normalizeAuthResponse(data);
}

// Sign out of one specific account on this browser. Works for the active account
// and for a parked one; either way that account leaves the switcher and its
// session is denylisted. A 404 means it was already gone — treat that as done.
export async function logoutAccount(userId: string): Promise<void> {
  await requestVoid(`${AUTH_BASE_PATH}/accounts/${encodeURIComponent(userId)}/logout`, {
    method: "POST",
    csrf: true,
    ignoreStatuses: [401, 404],
    fallbackMessage: i18n.t("common:errors.api.failedSignOutAccount"),
  });
}

// Revoke every session for THIS account, on every browser and device — the
// orthogonal twin of `logoutAllAccounts`, which ends every account on THIS
// browser. The two are one word apart and do opposite things, so reach for the
// one whose name matches the scope you mean.
//
// Includes the caller's own session: the server clears these cookies too, and
// the UI is expected to send the user back to sign-in afterwards.
export async function revokeAllSessions(): Promise<void> {
  await requestVoid(`${AUTH_BASE_PATH}/sessions/revoke-all`, {
    method: "POST",
    csrf: true,
    ignoreStatuses: [401],
    fallbackMessage: i18n.t("common:errors.api.failedSignOutAllDevices"),
  });
}

// Sign out of every account on this browser, not just the active one.
export async function logoutAllAccounts(): Promise<void> {
  await requestVoid(`${AUTH_BASE_PATH}/accounts/logout-all`, {
    method: "POST",
    csrf: true,
    ignoreStatuses: [401, 404],
    fallbackMessage: i18n.t("common:errors.api.failedSignOutAllAccounts"),
  });
}

/**
 * The sign-in options the bridge offers (public): its identity providers in
 * display order. An older bridge answers without `providers`; the login page
 * then shows the one button it always had.
 */
export async function getAuthConfig(): Promise<AuthConfig> {
  return requestJson(`${AUTH_BASE_PATH}/config`, {
    schema: AuthConfigSchema,
    emitOn401: false,
    skipAuthRetry: true,
    fallbackMessage: i18n.t("common:errors.api.failedLoadSignInOptions"),
  });
}

// Enter an identity provider's auth-code flow. This is a full-page navigation,
// NOT a fetch: the browser must follow the 302 to the IdP and back through the
// callback, which sets the session cookies before redirecting into the app.
export function beginSignIn(options: { provider?: string | null; park?: boolean } = {}): void {
  const query = new URLSearchParams();
  // Which configured provider to use; none (an older bridge) means its only one.
  if (options.provider) query.set("provider", options.provider);
  // `park` is the "add another account" path — the bridge stores the intent
  // against the flow's state, because the callback is a fresh GET from the IdP
  // and cannot carry our query through the redirect.
  if (options.park) query.set("park", "true");
  const qs = query.toString();
  window.location.href = `${AUTH_BASE_PATH}/oidc/login${qs ? `?${qs}` : ""}`;
}

/**
 * The question a sign-in stopped at: an account is already open at the provider
 * (`/login?choice=<id>`). Works only in the browser that started the sign-in,
 * and fails once it is answered or has expired.
 */
export async function getAccountChoice(id: string): Promise<AccountChoice> {
  return requestJson(`${AUTH_BASE_PATH}/oidc/choice?${new URLSearchParams({ id })}`, {
    schema: AccountChoiceSchema,
    emitOn401: false,
    skipAuthRetry: true,
    fallbackMessage: i18n.t("common:errors.api.failedLoadSignInOptions"),
  });
}

/** How the question can be answered; `cancel` leads back to where the sign-in began. */
export type AccountChoiceAnswer = "current" | "other" | "cancel";

// Answer it. A navigation like `beginSignIn`: the browser goes on to the provider.
export function answerAccountChoice(id: string, account: AccountChoiceAnswer): void {
  window.location.href = `${AUTH_BASE_PATH}/oidc/choice/continue?${new URLSearchParams({ id, account })}`;
}

// --- linked sign-in methods ------------------------------------------------
// The ways this account can sign in: the one it was created with (primary) and
// any linked while signed in. Linking is explicit only — the bridge never joins
// two identities because their email matches.
export async function getSignInMethods(): Promise<SignInMethods> {
  return requestJson(`${AUTH_BASE_PATH}/identities`, {
    schema: SignInMethodsSchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadSignInMethods"),
  });
}

/**
 * Start linking `provider` to this account. Returns the IdP's authorize URL;
 * the caller hands the browser to it, and the bridge's callback lands back on
 * `/?link=done` or `/?link=failed&reason=…`.
 */
export async function startSignInLink(provider: string): Promise<string> {
  const data = await requestJson(`${AUTH_BASE_PATH}/identities/link`, {
    method: "POST",
    body: { provider },
    csrf: true,
    schema: SignInLinkStartSchema,
    errorMessages: {
      404: i18n.t("common:errors.api.signInProviderUnavailable"),
      409: i18n.t("common:errors.api.signInMethodCannotLink"),
      429: i18n.t("common:errors.api.tooManyAttemptsPleaseTry"),
    },
    fallbackMessage: i18n.t("common:errors.api.failedLinkSignInMethod"),
  });
  return data.url;
}

// Remove one linked sign-in method. A 404 means it is already gone — done.
// The primary method has no id and cannot be removed.
export async function removeSignInMethod(id: string): Promise<void> {
  await requestVoid(`${AUTH_BASE_PATH}/identities/${encodeURIComponent(id)}`, {
    method: "DELETE",
    csrf: true,
    ignoreStatuses: [404],
    errorMessages: { 429: i18n.t("common:errors.api.tooManyAttemptsPleaseTry") },
    fallbackMessage: i18n.t("common:errors.api.failedRemoveSignInMethod"),
  });
}

// --- devices ---------------------------------------------------------------
// Where this account is signed in: every browser and phone app with a live session.
export async function getDeviceSessions(): Promise<DeviceSessions> {
  return requestJson(`${AUTH_BASE_PATH}/sessions`, {
    schema: DeviceSessionsSchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadDevices"),
  });
}

// Sign one other device out. A 404 means it is already gone — done. The bridge
// refuses the current session (409): that one ends with `logoutSession`.
export async function signOutDevice(id: string): Promise<void> {
  await requestVoid(`${AUTH_BASE_PATH}/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE",
    csrf: true,
    ignoreStatuses: [404],
    errorMessages: { 429: i18n.t("common:errors.api.tooManyAttemptsPleaseTry") },
    fallbackMessage: i18n.t("common:errors.api.failedSignOutDevice"),
  });
}

/**
 * Where the fresh Microsoft sign-in for secrets starts (plan 46 "step-up"):
 * the same re-auth route as account deletion, with the `secrets` purpose, so a
 * success opens the 10-minute window in which this session may write a saved
 * key. `popup` asks the bridge to finish on a page that tells the opener and
 * closes; without it the bridge lands back on `/plugins?tab=installed&reauth=done`.
 * A URL, not a fetch: the browser has to follow the redirects to Microsoft.
 */
export const secretsStepUpUrl = (popup: boolean): string =>
  `${AUTH_BASE_PATH}/oidc/login?reauth=true&purpose=secrets${popup ? "&popup=1" : ""}`;
