import { useId, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Loader2, Sparkle } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/shared/ui/collapsible";
import { Input } from "@/shared/ui/input";
import { Segmented } from "@/shared/ui/segmented";
import { StepUpNotice } from "@/shared/ui/step-up-notice";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { cn } from "@/shared/lib/utils";
import type { McpAuthHint } from "@/shared/lib/types";
import type { useMcpServerForm } from "@/features/plugins/hooks/useMcpServerForm";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";
import { McpSecretField } from "./McpSecretField";
import { McpTestResult } from "./McpTestResult";

const AUTH_IDS: McpAuthHint[] = ["oauth", "key", "none"];

/** Example values, shown as they are in every language. */
const URL_EXAMPLE = "https://mcp.example.com/mcp";
const HEADER_EXAMPLE = "X-Api-Key";

/**
 * "Add ▾ → Connector by URL" (plan 51): one that is not in the catalogue, by
 * its URL. Leaving the URL field checks the address with no credential and
 * picks how it signs in (a sign-in, an API key, or none), marked "Detected";
 * the user can still change it. The name may stay empty (the host stands in).
 * Under Advanced: a custom header for the key, and "Searches the web". A
 * sign-in server is added, then its sign-in opens in the same click.
 */
export function NewServerForm({
  form,
  onCancel,
}: {
  form: ReturnType<typeof useMcpServerForm>;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const authOptions = AUTH_IDS.map((id) => ({ id, label: t(`newServer.auth.${id}`) }));
  const nameId = useId();
  const urlId = useId();
  const urlHintId = useId();
  const authHintId = useId();
  const headerNameId = useId();
  const webSearchId = useId();
  const webSearchHintId = useId();
  const checking = form.test.status === "running";
  const auth = form.auth;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    form.submit();
  };

  return (
    <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col" noValidate>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-5 pt-1 scrollbar-muted">
        <div className="space-y-1.5">
          <label htmlFor={urlId} className="block text-[13px] font-medium text-foreground">
            {t("form.url")}
          </label>
          <Input
            id={urlId}
            type="url"
            inputMode="url"
            value={form.fields.url}
            onChange={(event) => form.setUrl(event.target.value)}
            onBlur={form.detect}
            placeholder={URL_EXAMPLE}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-describedby={urlHintId}
            aria-invalid={form.urlHint ? true : undefined}
            required
            className="font-mono text-[13px]"
          />
          <p id={urlHintId} className={cn("text-xs", form.urlHint ? "text-destructive" : "text-muted-foreground")}>
            {form.urlHint ?? t("newServer.urlHint")}
          </p>
        </div>

        <div className="space-y-1.5">
          <label htmlFor={nameId} className="block text-[13px] font-medium text-foreground">
            {t("form.name")} <span className="font-normal text-muted-foreground">{t("newServer.optional")}</span>
          </label>
          <Input
            id={nameId}
            value={form.fields.name}
            onChange={(event) => form.setName(event.target.value)}
            placeholder={t("newServer.namePlaceholder")}
            maxLength={120}
            autoComplete="off"
            aria-invalid={form.errors.name ? true : undefined}
          />
          {form.errors.name ? <p className="text-xs text-destructive">{form.errors.name}</p> : null}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="block text-[13px] font-medium text-foreground">{t("newServer.signIn")}</span>
            {checking ? (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" aria-live="polite">
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                {t("newServer.checking")}
              </span>
            ) : form.authDetected ? (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-primary" aria-live="polite">
                <Sparkle className="h-3 w-3" aria-hidden />
                {t("newServer.detected")}
              </span>
            ) : null}
          </div>
          <Segmented<McpAuthHint>
            ariaLabel={t("newServer.howSignsIn")}
            value={auth ?? "none"}
            onChange={form.setAuth}
            options={authOptions}
          />
          <p id={authHintId} className="text-xs text-muted-foreground">
            {auth ? t(`newServer.authHint.${auth}`) : t("newServer.detectHint")}
          </p>
        </div>

        {auth === "key" ? (
          <McpSecretField
            label={t("server.auth.key")}
            savedLine={null}
            action="replace"
            onAction={() => undefined}
            value={form.fields.token}
            onChange={form.setToken}
            placeholder={t("key.paste")}
          />
        ) : null}

        <Collapsible open={form.advancedOpen} onOpenChange={form.setAdvancedOpen}>
          <CollapsibleTrigger className="group relative -ml-1 inline-flex items-center gap-1 rounded-lg px-1 py-1 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']">
            <ChevronRight
              className="h-3.5 w-3.5 transition-transform duration-150 group-data-[state=open]:rotate-90 motion-reduce:transition-none"
              aria-hidden
            />
            {t("form.advanced")}
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-4 pt-3">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <label htmlFor={webSearchId} className="block text-[13px] font-medium text-foreground">
                  {t("form.webSearch")}
                </label>
                <p id={webSearchHintId} className="text-xs text-muted-foreground">
                  {t("form.webSearchHint")}
                </p>
              </div>
              <ToggleSwitch
                id={webSearchId}
                describedBy={webSearchHintId}
                checked={form.webSearch}
                disabled={form.saving}
                onToggle={() => form.setWebSearch(!form.webSearch)}
                label={t("form.webSearch")}
              />
            </div>
            {auth === "key" ? (
              <>
                <div className="space-y-1.5">
                  <label htmlFor={headerNameId} className="block text-[13px] font-medium text-foreground">
                    {t("form.headerName")}
                  </label>
                  <Input
                    id={headerNameId}
                    value={form.fields.headerName}
                    onChange={(event) => form.setHeaderName(event.target.value)}
                    placeholder={HEADER_EXAMPLE}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    aria-invalid={form.errors.header ? true : undefined}
                    className="font-mono"
                  />
                  <p className={cn("text-xs", form.errors.header ? "text-destructive" : "text-muted-foreground")}>
                    {form.errors.header ?? t("newServer.headerHint")}
                  </p>
                </div>
                <McpSecretField
                  label={t("form.headerValue")}
                  savedLine={null}
                  action="replace"
                  onAction={() => undefined}
                  value={form.fields.headerValue}
                  onChange={form.setHeaderValue}
                />
              </>
            ) : null}
          </CollapsibleContent>
        </Collapsible>

        {/* What the check found: the tools, or why it failed. A failure that
            only told how the server signs in is said by "Detected" above. */}
        {form.test.status === "failed" ||
        (form.test.status === "done" && (form.test.result.ok || !form.test.result.authHint)) ? (
          <McpTestResult test={form.test} />
        ) : null}
        {form.stepUp.pending ? <StepUpNotice onCancel={form.stepUp.cancel} /> : null}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-border/70 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 sm:pb-4">
        <Button type="button" variant="outline" onClick={onCancel} className={cn(PILL_BUTTON, TOUCH_HIT)}>
          {t("common:actions.cancel")}
        </Button>
        <Button type="submit" disabled={!form.ready} aria-busy={form.saving || undefined} className={cn(PILL_BUTTON, TOUCH_HIT, "min-w-[6rem]")}>
          {form.saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {form.connectMode ? t("newServer.addAndSignIn") : t("form.addServer")}
        </Button>
      </div>
    </form>
  );
}
