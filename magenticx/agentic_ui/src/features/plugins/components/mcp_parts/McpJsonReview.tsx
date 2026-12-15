import { AlertTriangle, Loader2, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import type { McpConfigPreview } from "@/shared/lib/types";
import { MCP_CHANGE_ACTION } from "@/features/plugins/lib/mcpJson";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";
import { McpSecretField } from "./McpSecretField";
import { StepUpNotice } from "@/shared/ui/step-up-notice";

/**
 * Review changes (plan 46 §4.5): what applying the edited `mcp.json` would
 * do, per server — added, changed, removed, with the bridge's notes — or the
 * errors that stop it, each with its line. Variables the file uses but that
 * have no saved value are asked for here, in write-only fields; one left
 * empty adds its server as "Key needed". Apply writes everything in one
 * transaction (behind the fresh sign-in when a key is involved).
 *
 * Nothing here shows a key: the notes come from the bridge, which never puts
 * a value in them, and the variable fields never show what was typed.
 */
export function McpJsonReview({
  preview,
  values,
  secretsWindow,
  applying,
  stepUp,
  onValue,
  onApply,
  onBack,
}: {
  preview: McpConfigPreview;
  values: Record<string, string>;
  secretsWindow: boolean;
  applying: boolean;
  stepUp: { pending: boolean; cancel: () => void };
  onValue: (name: string, value: string) => void;
  onApply: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation("plugins");
  const blocked = preview.errors.length > 0;
  return (
    <div className="space-y-5">
      {blocked ? (
        <section
          role="alert"
          aria-label={t("json.review.problemsLabel")}
          className="rounded-2xl border border-destructive/40 bg-destructive/5 px-4 py-3.5"
        >
          <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <AlertTriangle className="h-4 w-4 text-destructive" aria-hidden />
            {t("json.review.blocked")}
          </p>
          <ul className="mt-2 space-y-1 text-[13px] leading-snug">
            {preview.errors.map((error, index) => (
              <li key={index} className="flex gap-2">
                <span className="w-14 shrink-0 font-mono text-[12px] tabular-nums text-muted-foreground">
                  {error.line !== null ? t("json.review.line", { line: error.line }) : t("json.review.file")}
                </span>
                <span className="min-w-0 flex-1 text-foreground [overflow-wrap:anywhere]">{error.message}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="mcp-review-heading" className="space-y-2">
        <h3 id="mcp-review-heading" className="text-sm font-semibold text-foreground">
          {t("json.review.changes")}
        </h3>
        {preview.changes.length ? (
          <ul className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/70 bg-card">
            {preview.changes.map((change) => {
              const { labelKey, Icon, tone } = MCP_CHANGE_ACTION[change.action];
              return (
                <li key={`${change.action}:${change.server}`} className="px-3.5 py-3">
                  <div className="flex items-center gap-2.5">
                    <span className={cn("grid h-6 w-6 shrink-0 place-items-center rounded-full", tone)} aria-hidden>
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] font-semibold text-foreground">
                      {change.server}
                    </span>
                    <span className="shrink-0 text-xs font-medium text-muted-foreground">{t(labelKey)}</span>
                  </div>
                  {change.notes.length ? (
                    <ul className="ml-[2.125rem] mt-1.5 list-disc space-y-0.5 pl-4 text-[12.5px] leading-snug text-muted-foreground marker:text-border">
                      {change.notes.map((note, index) => (
                        <li key={index}>{note}</li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-[13px] text-muted-foreground">{t("json.review.noChanges")}</p>
        )}
      </section>

      {preview.needsVariables.length && !blocked ? (
        <section aria-labelledby="mcp-vars-heading" className="space-y-3">
          <div>
            <h3 id="mcp-vars-heading" className="text-sm font-semibold text-foreground">
              {t("json.review.keysToAdd")}
            </h3>
            <p className="mt-0.5 text-[12.5px] leading-snug text-muted-foreground">
              {t("json.review.keysHint")}
            </p>
          </div>
          {preview.needsVariables.map((name) => (
            <McpSecretField
              key={name}
              label={`\${${name}}`}
              savedLine={null}
              action="replace"
              onAction={() => undefined}
              value={values[name] ?? ""}
              onChange={(value) => onValue(name, value)}
              placeholder={t("json.review.pasteValue")}
              disabled={applying}
            />
          ))}
        </section>
      ) : null}

      {preview.needsStepUp && !secretsWindow && !blocked && !stepUp.pending ? (
        <p className="flex items-start gap-2 text-[12.5px] leading-snug text-muted-foreground">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
          {t("json.review.stepUp")}
        </p>
      ) : null}
      {stepUp.pending ? <StepUpNotice onCancel={stepUp.cancel} /> : null}

      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onBack} className={cn(PILL_BUTTON, TOUCH_HIT, "font-medium")}>
          {t("json.review.back")}
        </Button>
        <Button
          type="button"
          onClick={onApply}
          disabled={blocked || applying || preview.changes.length === 0}
          aria-busy={applying || undefined}
          className={cn(PILL_BUTTON, TOUCH_HIT)}
        >
          {applying ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t("json.review.apply")}
        </Button>
      </div>
    </div>
  );
}
