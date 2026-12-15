import { CheckCircle2, KeyRound, Loader2, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import type { McpFormTest } from "@/shared/lib/types";
import { testErrorText, toolAccess, toolSummary } from "@/features/plugins/lib/mcpServers";

/**
 * A connection test's answer (plan 46): "Found 7 tools" with each tool's name
 * and access (Read-only / Changes things), or one friendly line for why it
 * failed. Announced politely, so a screen reader hears the outcome without
 * losing its place in the form.
 */
export function McpTestResult({ test, className }: { test: McpFormTest; className?: string }) {
  const { t } = useTranslation("plugins");
  return (
    <div aria-live="polite" className={cn(test.status === "idle" && "sr-only", className)}>
      {test.status === "running" ? (
        <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          {t("test.running")}
        </p>
      ) : test.status === "failed" ? (
        <Outcome tone="error" text={test.message} />
      ) : test.status === "done" ? (
        test.result.ok ? (
          <div className="space-y-2">
            <Outcome
              tone="ok"
              text={
                test.result.tools.length
                  ? t("test.foundTools", { tools: toolSummary(test.result.tools) })
                  : t("test.connectedNoTools")
              }
            />
            {test.result.tools.length ? (
              <ul
                aria-label={t("test.toolsFound")}
                className="max-h-48 divide-y divide-border/50 overflow-y-auto rounded-xl border border-border/70 scrollbar-muted"
              >
                {test.result.tools.map((tool) => (
                  <li key={tool.name} className="flex items-center gap-3 px-3 py-1.5 text-[12.5px]">
                    <span className="min-w-0 flex-1 truncate font-mono font-semibold text-foreground" title={tool.name}>
                      {tool.name}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 text-[11.5px]",
                        tool.readOnly && !tool.destructive ? "text-muted-foreground" : "text-warning",
                      )}
                    >
                      {toolAccess(tool)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : (
          <Outcome
            // OAuth is not a failure: the server wants the user's own sign-in.
            tone={test.result.errorCode === "oauth_required" ? "info" : "error"}
            text={testErrorText(test.result.errorCode)}
          />
        )
      ) : null}
    </div>
  );
}

function Outcome({ tone, text }: { tone: "ok" | "info" | "error"; text: string }) {
  const Icon = tone === "ok" ? CheckCircle2 : tone === "info" ? KeyRound : XCircle;
  return (
    <p
      className={cn(
        "flex items-start gap-2 text-[13px] leading-snug",
        tone === "error" ? "text-destructive" : "text-foreground",
      )}
    >
      <Icon
        className={cn(
          "mt-0.5 h-3.5 w-3.5 shrink-0",
          tone === "ok" ? "text-success" : tone === "info" ? "text-primary" : "text-destructive",
        )}
        aria-hidden
      />
      <span>{text}</span>
    </p>
  );
}
