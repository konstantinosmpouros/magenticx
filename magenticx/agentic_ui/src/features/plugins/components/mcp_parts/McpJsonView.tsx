import { useMemo } from "react";
import { Download, KeyRound, PencilLine } from "lucide-react";

import { CodeView } from "@/shared/ui/code-view";
import { CopyButton } from "@/shared/ui/copy-button";
import { cn } from "@/shared/lib/utils";
import type { McpConfigView } from "@/shared/lib/types";
import { tokenizeJson } from "@/features/plugins/lib/mcpJson";
import { secretLine } from "@/features/plugins/lib/mcpServers";
import { TOOLBAR_PILL, TOUCH_HIT_SM } from "@/features/plugins/lib/styles";

/**
 * The read-only `mcp.json` (plan 46 §4.5): the user's servers in the format
 * every MCP client reads (Claude Code, Cursor, VS Code…), coloured like the
 * agent builder's YAML, with Copy, Download `mcp.json` and Edit JSON.
 *
 * Beside it, the Variables: every `${VARIABLE}` the file uses and whether its
 * value is saved. Values are never in the file and never here; "ends in abcd"
 * and "last used" appear only when the bridge sends them (inside the
 * fresh-sign-in window). Built-in servers and on/off, Trusted and per-agent
 * choices are not in the file: no other client has a field for them.
 */
export function McpJsonView({
  config,
  onDownload,
  onEdit,
}: {
  config: McpConfigView;
  onDownload: () => void;
  onEdit: () => void;
}) {
  const lines = useMemo(() => tokenizeJson(config.json), [config.json]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <CopyButton text={config.json} className={cn(TOOLBAR_PILL, TOUCH_HIT_SM)} />
        <button type="button" onClick={onDownload} className={cn(TOOLBAR_PILL, TOUCH_HIT_SM)}>
          <Download aria-hidden />
          Download mcp.json
        </button>
        <button type="button" onClick={onEdit} className={cn(TOOLBAR_PILL, TOUCH_HIT_SM, "ml-auto")}>
          <PencilLine aria-hidden />
          Edit JSON
        </button>
      </div>

      <CodeView lines={lines} label="mcp.json" className="max-h-[28rem] bg-card" />

      <section aria-labelledby="mcp-variables-heading" className="space-y-2">
        <div className="flex items-baseline gap-2">
          <h3 id="mcp-variables-heading" className="text-sm font-semibold text-foreground">
            Variables
          </h3>
          <span className="text-[13px] tabular-nums text-muted-foreground">{config.variables.length}</span>
        </div>
        {config.variables.length ? (
          <ul className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/70 bg-card">
            {config.variables.map((variable) => (
              <li key={variable.name} className="flex items-center gap-3 px-3.5 py-2.5 text-[13px]">
                <KeyRound className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] font-semibold text-foreground">
                  {"${"}
                  {variable.name}
                  {"}"}
                </span>
                <span
                  className={cn(
                    "shrink-0 text-xs tabular-nums",
                    variable.state === "saved" ? "text-muted-foreground" : "text-warning",
                  )}
                >
                  {secretLine({
                    state: variable.state,
                    hint: variable.hint,
                    createdAt: null,
                    lastUsedAt: variable.lastUsedAt,
                    usesToday: null,
                  })}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-muted-foreground">
            No keys: every server in the file signs in with OAuth or needs none.
          </p>
        )}
      </section>
    </div>
  );
}
