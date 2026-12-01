import { AlertCircle, CheckCircle2, CircleDashed, Power, XCircle } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import type { McpServer } from "@/shared/lib/types";
import { serverStatus } from "@/features/plugins/lib/mcpServers";

/**
 * A server's status on its row and in Details: Ready, Connected, Connect
 * needed, Key needed, Tools changed, Unreachable, Off… One chip, the most
 * pressing state first (lib/mcpServers `serverStatus`). Icon and words carry
 * the state; the tint only repeats it, so colour is never the only signal.
 * The same quiet pill as PluginsChip, with a leading icon.
 */
export function McpHealthChip({ server, className }: { server: McpServer; className?: string }) {
  const status = serverStatus(server);
  const Icon =
    status.tone === "ok"
      ? CheckCircle2
      : status.tone === "attention"
        ? AlertCircle
        : status.tone === "error"
          ? XCircle
          : server.enabled
            ? CircleDashed
            : Power;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-medium leading-4",
        status.tone === "ok" && "bg-success/10 text-success",
        status.tone === "attention" && "bg-warning/10 text-warning",
        status.tone === "error" && "bg-destructive/10 text-destructive",
        status.tone === "neutral" && "bg-muted text-muted-foreground",
        className,
      )}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {status.label}
    </span>
  );
}
