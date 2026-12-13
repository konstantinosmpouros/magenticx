import type { ReactNode } from "react";
import { Sparkles } from "lucide-react";

import { McpIcon } from "@/shared/ui/mcp-icon";
import type { PluginsKind } from "@/shared/lib/types";

/**
 * A section heading on the Plugins page: the kind's own mark (the MCP logo,
 * or Sparkles for skills), its name and a count, with an optional line under
 * it and an action at the right (Show all, mcp.json).
 */
export function KindHeading({
  kind,
  title,
  count,
  description,
  action,
}: {
  kind: PluginsKind;
  title: string;
  count?: number | null;
  description?: string;
  action?: ReactNode;
}) {
  const Icon = kind === "mcp" ? McpIcon : Sparkles;
  return (
    <div className="mb-3 flex items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
          <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
          {title}
          {count !== undefined && count !== null ? (
            <span className="text-sm font-normal tabular-nums text-muted-foreground">{count}</span>
          ) : null}
        </h2>
        {description ? <p className="mt-0.5 text-[13px] text-muted-foreground">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}
