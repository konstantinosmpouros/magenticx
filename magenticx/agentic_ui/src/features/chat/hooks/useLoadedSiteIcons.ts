/**
 * Loads the icons of `sites` ahead and says which can be shown without a flash:
 * those loaded, and those that have none (their first letter stands in). The
 * same address as `SiteIcon`'s, so the browser shows it at once. Without a
 * session nothing is asked for and every letter is ready.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { useSessionUserId } from "@/shared/hooks/useSessionUserId";
import { faviconUrl } from "@/shared/lib/api";
import { markSiteIconFailed, siteIconFailed } from "@/shared/lib/siteIcons";

export function useLoadedSiteIcons(sites: readonly string[]): (site: string) => boolean {
  const userId = useSessionUserId();
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(() => new Set());
  // Held while the scene is there, so the browser keeps them at hand.
  const images = useRef(new Map<string, HTMLImageElement>());
  const wanted = sites.join(" ");
  useEffect(() => {
    if (!userId) return;
    for (const site of wanted.split(" ")) {
      if (!site || images.current.has(site) || siteIconFailed(site)) continue;
      const image = new Image();
      images.current.set(site, image);
      const settle = () => setLoaded((was) => new Set(was).add(site));
      image.referrerPolicy = "no-referrer";
      image.onload = settle;
      image.onerror = () => {
        markSiteIconFailed(site);
        settle();
      };
      image.src = faviconUrl(userId, site);
    }
  }, [userId, wanted]);
  return useCallback((site) => !userId || loaded.has(site) || siteIconFailed(site), [userId, loaded]);
}
