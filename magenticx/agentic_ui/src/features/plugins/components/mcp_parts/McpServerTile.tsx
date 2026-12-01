import { McpIcon } from "@/shared/ui/mcp-icon";
import { cn } from "@/shared/lib/utils";

/**
 * The 36px icon tile that leads an MCP server's row, its Details header and
 * a catalogue entry: the vendor's logo when the catalogue has one (a
 * same-origin path, checked in api/plugins), else the MCP mark. Decorative:
 * the server's name beside it says which one it is.
 */
export function McpServerTile({ logo, className }: { logo?: string | null; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-muted text-foreground/80",
        className,
      )}
    >
      {logo ? (
        <img src={logo} alt="" className="h-5 w-5 object-contain" loading="lazy" decoding="async" />
      ) : (
        <McpIcon className="h-5 w-5" />
      )}
    </span>
  );
}
