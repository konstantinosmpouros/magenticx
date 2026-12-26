/**
 * The page somebody opened while signed out (a link, a notification on the
 * phone), kept over the sign-in, which always lands on "/".
 *
 * In sessionStorage: it is this tab's own address, never a value from a link,
 * so it cannot lead to another site. Read once. Storage can be missing or
 * throw; the sign-in then ends on the home page, as before.
 */
const KEY = "mx.returnTo";

export function rememberReturnTo(path: string): void {
  if (path === "/" || path.startsWith("/login")) return;
  try {
    window.sessionStorage.setItem(KEY, path);
  } catch {
    // No storage: home it is.
  }
}

export function takeReturnTo(): string | null {
  try {
    const path = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    return path;
  } catch {
    return null;
  }
}
