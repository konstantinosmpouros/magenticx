/**
 * A connector's mark in the chain of thought: its catalogue logo, else its
 * site's icon through the bridge's proxy, else the MCP mark. On the logo plate,
 * as on the approval card: brand marks are drawn for white, and GitHub's black
 * cat vanishes on the dark theme without it.
 */
import { cn } from "@/shared/lib/utils";
import { McpIcon } from "@/shared/ui/mcp-icon";
import { SiteIcon } from "@/shared/ui/site-icon";

export function ServerMark({ logo, site, className }: { logo: string | null; site: string | null; className?: string }) {
  if (!logo && !site) return <McpIcon className={className} />;
  return (
    <span className={cn("flex shrink-0 items-center justify-center rounded-[4px] bg-logo-plate p-px", className)}>
      {logo ? (
        <img src={logo} alt="" draggable={false} className="size-full object-contain" />
      ) : (
        <SiteIcon site={site as string} size={14} className="size-full rounded-[3px]" />
      )}
    </span>
  );
}
