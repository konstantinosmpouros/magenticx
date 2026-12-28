import { useState, type ReactNode } from "react";

import { faviconUrl } from "@/shared/lib/api";
import { useSessionUserId } from "@/shared/hooks/useSessionUserId";
import { knownLogoLook, readLogoLook, type LogoLook } from "@/shared/lib/logoLook";
import { markSiteIconFailed, siteIconFailed, siteInitial } from "@/shared/lib/siteIcons";
import { cn } from "@/shared/lib/utils";

/**
 * The icon tile that leads an MCP server's row and a catalogue card: the
 * vendor's logo, else the server name's initial. A skill's tile is the same one,
 * with its own mark (`fallback`) in the initial's place.
 *
 * The logo is the icon of the vendor's site (`host`: a catalogue entry's
 * vendor site, or a custom server's own domain, named by the bridge). Like
 * `shared/ui/site-icon` it is always served by our own origin (`faviconUrl`;
 * the bridge fetches and caches it, no third party sees the user), sent with
 * no referrer, and a host whose icon failed is not asked again this session.
 *
 * How the logo sits is read from its own pixels (`logoLook`): a finished app
 * icon fills the tile, a bare mark sits on a quiet one, and only a logo we
 * cannot place gets the white plate every vendor logo is drawn for.
 * Decorative: the server's name beside it says which one it is.
 */
export function McpServerTile({
  host,
  name,
  size = "md",
  fallback,
  className,
}: {
  host?: string | null;
  name: string;
  /** `sm`: a 20px chip in a list row (a filter's server list); `xl`: a server page's head. */
  size?: "sm" | "md" | "lg" | "xl";
  /** Drawn instead of the initial when there is no logo. */
  fallback?: ReactNode;
  className?: string;
}) {
  const userId = useSessionUserId();
  const [failed, setFailed] = useState<string | null>(null);
  const [read, setRead] = useState<{ host: string; look: LogoLook } | null>(null);
  const showLogo = Boolean(userId && host && failed !== host && !siteIconFailed(host));
  const look = host ? (read?.host === host ? read.look : knownLogoLook(host)) : undefined;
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
        !showLogo || look !== "plate" ? "bg-muted text-muted-foreground" : "bg-logo-plate ring-1 ring-inset ring-border/70",
        // A hairline over a filling icon, so a white one still has an edge on a white page.
        showLogo && look === "fill" && "relative after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-inset after:ring-foreground/10 after:content-['']",
        className,
      )}
    >
      {showLogo && userId && host ? (
        <img
          src={faviconUrl(userId, host)}
          alt=""
          className={cn(
            look === "fill"
              ? "h-full w-full object-cover"
              : size === "xl"
                ? "h-9 w-9 object-contain"
                : size === "lg"
                  ? "h-6 w-6 object-contain"
                  : size === "sm"
                    ? "h-3.5 w-3.5 object-contain"
                    : "h-5 w-5 object-contain",
            look === "ink" && "dark:invert",
            // Not shown until we know how it sits, or a white box would flash first.
            !look && "opacity-0",
          )}
          onLoad={(event) => setRead({ host, look: readLogoLook(host, event.currentTarget) })}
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
      ) : fallback ? (
        fallback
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
