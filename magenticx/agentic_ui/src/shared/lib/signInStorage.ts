/**
 * Per-browser memory of the identity provider last used to sign in, so the
 * sign-in page can put it first ("Last used") when several are configured.
 *
 * Like `effortStorage.ts`, a small preference outside the IndexedDB UI
 * snapshot. Only the provider id is stored (`keycloak`, …: no account, email or
 * token), and it is read back through the bridge's id pattern, so anything
 * else reads as nothing.
 */
const KEY = "mx_last_sign_in_provider";
const PROVIDER_ID = /^[a-z][a-z0-9_]{0,31}$/;

/** The provider id last signed in with, or null (also when storage is unavailable). */
export function loadLastSignInProvider(): string | null {
  try {
    const value = localStorage.getItem(KEY);
    return value && PROVIDER_ID.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function saveLastSignInProvider(providerId: string): void {
  if (!PROVIDER_ID.test(providerId)) return;
  try {
    localStorage.setItem(KEY, providerId);
  } catch {
    // localStorage unavailable — the page just keeps the bridge's order
  }
}
