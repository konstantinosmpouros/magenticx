import { useState } from "react";

import { faviconUrl } from "@/shared/lib/api";
import { useSessionUserId } from "@/shared/hooks/useSessionUserId";
import { markSiteIconFailed, siteIconFailed, siteInitial } from "@/shared/lib/siteIcons";
import { cn } from "@/shared/lib/utils";

/**
 * The icon tile that leads an MCP server's row and a catalogue card: the
 * vendor's logo, else the server name's initial.
 *
 * The logo is the icon of the vendor's site (`host`: a catalogue entry's
 * vendor site, or a custom server's own domain, named by the bridge). Like
 * `shared/ui/site-icon` it is always served by our own origin (`faviconUrl`;
 * the bridge fetches and caches it, no third party sees the user), sent with
 * no referrer, and a host whose icon failed is not asked again this session.
 *
 * Behind a logo the tile is the logo plate (white in every theme, as on the
 * approval card): vendor logos are drawn for a light page, and a dark one
 * (GitHub, Notion) vanishes on a dark tile.
 * Decorative: the server's name beside it says which one it is.
 */
export function McpServerTile({
  host,
  name,
  size = "md",
  className,
}: {
  host?: string | null;
  name: string;
  /** `sm`: a 20px chip in a list row (a filter's server list); `xl`: a server page's head. */
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
}) {
  const userId = useSessionUserId();
  const [failed, setFailed] = useState<string | null>(null);
  const showLogo = Boolean(userId && host && failed !== host && !siteIconFailed(host));
  const box =
    size === "xl"
      ? "h-14 w-14 rounded-2xl"
      : size === "lg"
        ? "h-10 w-10 rounded-xl"
        : size === "sm"
          ? "h-5 w-5 rounded-md"
          : "h-9 w-9 rounded-[10px]";

  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden",
        box,
        showLogo ? "bg-logo-plate ring-1 ring-inset ring-border/70" : "bg-muted text-muted-foreground",
        className,
      )}
    >
      {showLogo && userId && host ? (
        <img
          src={faviconUrl(userId, host)}
          alt=""
          className={
            size === "xl"
              ? "h-8 w-8 object-contain"
              : size === "lg"
                ? "h-6 w-6 object-contain"
                : size === "sm"
                  ? "h-3.5 w-3.5 object-contain"
                  : "h-5 w-5 object-contain"
          }
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          data-testid="mcp-logo"
          onError={() => {
            markSiteIconFailed(host);
            setFailed(host);
          }}
        />
      ) : (
        <span
          className={cn("font-semibold", size === "sm" ? "text-[10px]" : size === "xl" ? "text-xl" : "text-sm")}
          data-testid="mcp-logo-fallback"
        >
          {siteInitial(name)}
        </span>
      )}
    </span>
  );
}
