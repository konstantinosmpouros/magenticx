/**
 * Where a site's icon is served (source chips, citation pills, the Sources
 * panel). The bridge fetches and caches the icon itself, so the browser only
 * ever asks our own origin: no third party (nor the site) learns which pages
 * the user researched. Session-cookie auth, the user's own id in the path;
 * 404 when the site has no usable icon.
 */
import { FAVICONS_BASE_PATH } from "./paths";

/**
 * Bumped when the bridge changes which icon it picks, so browsers drop the
 * copy they cached for a day (`max-age=86400`) and ask again. The bridge
 * ignores it. v2: icons blank on white give way to the next service's.
 * v3: Google's come at 64px, where a small wordmark still shows.
 */
const FAVICON_REVISION = "3";

export function faviconUrl(userId: string, host: string): string {
  return `${FAVICONS_BASE_PATH}/${encodeURIComponent(userId)}?host=${encodeURIComponent(host)}&v=${FAVICON_REVISION}`;
}
