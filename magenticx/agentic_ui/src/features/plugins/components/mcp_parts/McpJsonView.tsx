import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Braces, Download, KeyRound, PencilLine } from "lucide-react";

import { CodeView } from "@/shared/ui/code-view";
import { CopyButton } from "@/shared/ui/copy-button";
import { cn } from "@/shared/lib/utils";
import type { McpConfigView } from "@/shared/lib/types";
import { tokenizeJson } from "@/features/plugins/lib/mcpJson";
import { secretLine } from "@/features/plugins/lib/mcpServers";
import { TOUCH_HIT_SM } from "@/features/plugins/lib/styles";

/** A quiet action in the file window's title bar. */
/** The file name, shown as it is in every language. */
const MCP_JSON = "mcp.json";

const BAR_BUTTON =
  "inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground focus-ring [&_svg]:size-3.5";

/**
 * The read-only `mcp.json` (plan 46 §4.5): the user's servers in the format
 * every MCP client reads (Claude Code, Cursor, VS Code…), shown as a file
 * window — its name in the title bar with Copy, Download and Edit beside it,
 * the JSON coloured like the agent builder's YAML underneath.
 *
 * Under the file, the Variables as chips: every `${VARIABLE}` the file uses
 * and whether its value is saved. Values are never in the file and never
 * here; "ends in abcd" and "last used" appear only when the bridge sends them
 * (inside the fresh-sign-in window). On/off and per-agent choices
 * are not in the file: no other client has a field for them.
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
  const { t } = useTranslation(["plugins", "common"]);
  const lines = useMemo(() => tokenizeJson(config.json), [config.json]);
  return (
    <div className="space-y-5">
      <div className="overflow-hidden rounded-2xl border border-border/70 bg-muted/25">
        <div className="flex items-center gap-1 border-b border-border/60 bg-background/60 py-1.5 pl-3.5 pr-1.5">
          <Braces className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
          <span className="ml-1 min-w-0 flex-1 truncate font-mono text-xs font-semibold text-foreground">
            {MCP_JSON}
          </span>
          <CopyButton text={config.json} className={cn(BAR_BUTTON, TOUCH_HIT_SM)} />
          <button
            type="button"
            onClick={onDownload}
            aria-label={t("json.view.downloadLabel")}
            className={cn(BAR_BUTTON, TOUCH_HIT_SM)}
          >
            <Download aria-hidden />
            {t("json.view.download")}
          </button>
          <span aria-hidden className="mx-1 h-4 w-px bg-border" />
          <button
            type="button"
            onClick={onEdit}
            aria-label={t("json.view.editLabel")}
            className={cn(BAR_BUTTON, TOUCH_HIT_SM, "text-foreground")}
          >
            <PencilLine aria-hidden />
            {t("common:actions.edit")}
          </button>
        </div>
        <CodeView
          lines={lines}
          label={MCP_JSON}
          className="max-h-[22rem] rounded-none border-0 bg-transparent"
        />
      </div>

      <section aria-labelledby="mcp-variables-heading" className="space-y-2.5">
        <div className="flex items-baseline gap-2">
          <h3 id="mcp-variables-heading" className="text-sm font-semibold text-foreground">
            {t("json.view.variables")}
          </h3>
          <span className="text-[13px] tabular-nums text-muted-foreground">{config.variables.length}</span>
        </div>
        {config.variables.length ? (
          <ul className="flex flex-wrap gap-2">
            {config.variables.map((variable) => {
              const saved = variable.state === "saved";
              return (
                <li
                  key={variable.name}
                  className="inline-flex max-w-full items-center gap-2 rounded-full border border-border/70 bg-card py-1 pl-2.5 pr-3 text-xs"
                >
                  <KeyRound className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 truncate font-mono font-semibold text-foreground">
                    {"${"}
                    {variable.name}
                    {"}"}
                  </span>
                  <span aria-hidden className="h-3 w-px shrink-0 bg-border" />
                  {/* The dot is decoration: the words say saved or not. */}
                  <span
                    aria-hidden
                    className={cn("h-1.5 w-1.5 shrink-0 rounded-full", saved ? "bg-success" : "bg-warning")}
                  />
                  <span
                    className={cn("shrink-0 tabular-nums", saved ? "text-muted-foreground" : "text-warning")}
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
              );
            })}
          </ul>
        ) : (
          <p className="text-[13px] text-muted-foreground">
            {t("json.view.noKeys")}
          </p>
        )}
      </section>
    </div>
  );
}
