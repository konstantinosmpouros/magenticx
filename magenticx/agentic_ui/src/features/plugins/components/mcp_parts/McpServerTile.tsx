import { McpIcon } from "@/shared/ui/mcp-icon";
import { cn } from "@/shared/lib/utils";

/**
 * The 36px icon tile that leads an MCP server's row and its Details header,
 * carrying the MCP mark so every configured server reads as one. Decorative:
 * the server's name beside it says which one it is.
 */
export function McpServerTile({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-muted text-foreground/80",
        className,
      )}
    >
      <McpIcon className="h-5 w-5" />
    </span>
  );
}
