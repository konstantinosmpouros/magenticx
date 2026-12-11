/**
 * The client's rules for a user's own model server (plan 47 §3.12): the
 * bounds the bridge accepts, the first look at an address, and the name a
 * server gets when the user gives none. The bridge decides; the egress proxy
 * is the real guard.
 */

export const SERVER_NAME_MAX = 48;
export const SERVER_URL_MAX = 300;

/** What is wrong with a typed address, or null when it may be sent. */
export function customServerUrlProblem(text: string): string | null {
  const value = text.trim();
  if (!value) return "Enter the server's address.";
  if (!/^https?:\/\//i.test(value)) return "Use an http:// or https:// address.";
  try {
    const url = new URL(value);
    if (url.username || url.password) return "Leave the user name and password out of the address: put a key below.";
    if (!url.hostname) return "Enter the server's address.";
  } catch {
    return "This is not a valid address.";
  }
  return value.length > SERVER_URL_MAX ? `Keep the address under ${SERVER_URL_MAX} characters.` : null;
}

/** Whether a typed address is plain http: its key (if any) would travel unencrypted. */
export function isPlainHttp(text: string): boolean {
  return /^http:\/\//i.test(text.trim());
}

/** An unnamed server's name: its address's host ("llm.example.com"), within the name's bound. */
export function defaultServerName(baseUrl: string): string {
  try {
    return new URL(baseUrl.trim()).hostname.slice(0, SERVER_NAME_MAX) || "Custom server";
  } catch {
    return "Custom server";
  }
}
