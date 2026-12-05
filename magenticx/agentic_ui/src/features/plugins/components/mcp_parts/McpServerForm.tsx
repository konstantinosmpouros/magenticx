import { useId, type FormEvent } from "react";
import { ChevronRight, Loader2, Plug } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/shared/ui/collapsible";
import { Input } from "@/shared/ui/input";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { cn } from "@/shared/lib/utils";
import type { McpServer } from "@/shared/lib/types";
import type { useMcpServerForm } from "@/features/plugins/hooks/useMcpServerForm";
import { keyHint, secretLine } from "@/features/plugins/lib/mcpServers";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";
import { McpKeyLink } from "./McpKeyLink";
import { McpSecretField } from "./McpSecretField";
import { StepUpNotice } from "@/shared/ui/step-up-notice";
import { McpTestResult } from "./McpTestResult";

/**
 * The server form (plan 46 §4.4.1): the same fields as a server in the Claude
 * API's MCP connector — Name, URL, Authorization token — in that order, and
 * under Advanced one custom header for servers that want their key elsewhere.
 * No auth-type picker: when the test says the server signs users in with
 * OAuth, Save becomes Connect on its own.
 *
 * "Searches the web" marks a custom server as a web search server: only such
 * servers' results get source citations in answers.
 *
 * A catalogue server's URL is the vendor's, so editing one shows only its key
 * (its web search flag is the catalogue's, shown on its row): one field, sent
 * as the token, which the bridge puts where the vendor wants it (Exa's
 * `x-api-key`); an optional key can be cleared to go back to the free limits.
 * The form's state and its rules live in `useMcpServerForm`; this renders it.
 */
export function McpServerForm({
  form,
  server,
  onCancel,
}: {
  form: ReturnType<typeof useMcpServerForm>;
  /** The server being edited; null when adding. */
  server: McpServer | null;
  onCancel: () => void;
}) {
  const nameId = useId();
  const nameHintId = useId();
  const urlId = useId();
  const urlHintId = useId();
  const headerNameId = useId();
  const webSearchId = useId();
  const webSearchHintId = useId();
  const keyOnly = server !== null && server.kind !== "remote";
  // A catalogue server's one key is saved as a token or in the vendor's header alike.
  const tokenSaved =
    (keyOnly || server?.authType === "token") && server?.secret?.state === "saved"
      ? secretLine(server.secret)
      : null;
  const headerSaved =
    server?.authType === "header" && server.secret?.state === "saved" ? secretLine(server.secret) : null;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    form.submit();
  };

  return (
    <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col" noValidate>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-4 pt-1 scrollbar-muted">
        {keyOnly ? null : (
          <>
            <div className="space-y-1.5">
              <label htmlFor={nameId} className="block text-[13px] font-medium text-foreground">
                Name
              </label>
              <Input
                id={nameId}
                value={form.fields.name}
                onChange={(event) => form.setName(event.target.value)}
                placeholder="My tools"
                maxLength={120}
                autoComplete="off"
                aria-invalid={form.errors.name ? true : undefined}
                aria-describedby={nameHintId}
                required
              />
              <p
                id={nameHintId}
                className={cn("text-xs", form.errors.name ? "text-destructive" : "text-muted-foreground")}
              >
                {form.errors.name ?? "Shown in your list; its tools are named after it."}
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={urlId} className="block text-[13px] font-medium text-foreground">
                URL
              </label>
              <Input
                id={urlId}
                type="url"
                inputMode="url"
                value={form.fields.url}
                onChange={(event) => form.setUrl(event.target.value)}
                placeholder="https://tools.example.com/mcp"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-describedby={urlHintId}
                required
                className="font-mono"
              />
              <p
                id={urlHintId}
                className={cn("text-xs", form.urlHint ? "text-warning" : "text-muted-foreground")}
              >
                {form.urlHint ?? "A remote server's https:// address. Local (stdio) servers can't run in the cloud."}
              </p>
            </div>
          </>
        )}

        <McpSecretField
          label={keyOnly ? `${server?.name ?? "Server"} key` : "Authorization token"}
          hint={
            keyOnly
              ? keyHint(server?.key ?? null)
              : "Optional. Sent as “Authorization: Bearer …” on every call, like the Claude API does."
          }
          savedLine={tokenSaved}
          action={form.tokenAction}
          onAction={form.setTokenAction}
          value={form.fields.token}
          onChange={form.setToken}
          placeholder={keyOnly && !tokenSaved ? (server?.key?.optional ? "Optional" : "Paste your key") : undefined}
        />
        {keyOnly && server ? <McpKeyLink name={server.name} url={server.key?.url ?? null} /> : null}

        {keyOnly ? null : (
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <label htmlFor={webSearchId} className="block text-[13px] font-medium text-foreground">
                Searches the web
              </label>
              <p id={webSearchHintId} className="text-xs text-muted-foreground">
                Its results get source citations in answers.
              </p>
            </div>
            <ToggleSwitch
              id={webSearchId}
              checked={form.webSearch}
              disabled={form.saving}
              onToggle={() => form.setWebSearch(!form.webSearch)}
              label="Searches the web"
              describedBy={webSearchHintId}
            />
          </div>
        )}

        {keyOnly ? null : (
          <Collapsible open={form.advancedOpen} onOpenChange={form.setAdvancedOpen}>
            <CollapsibleTrigger className="group relative -ml-1 inline-flex items-center gap-1 rounded-lg px-1 py-1 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']">
              <ChevronRight
                className="h-3.5 w-3.5 transition-transform duration-150 group-data-[state=open]:rotate-90 motion-reduce:transition-none"
                aria-hidden
              />
              Advanced
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-3 pt-3">
              <p className="text-xs text-muted-foreground">
                For a server that wants its key in a header of its own instead of the token.
              </p>
              <div className="space-y-1.5">
                <label htmlFor={headerNameId} className="block text-[13px] font-medium text-foreground">
                  Custom header name
                </label>
                <Input
                  id={headerNameId}
                  value={form.fields.headerName}
                  onChange={(event) => form.setHeaderName(event.target.value)}
                  placeholder="X-Api-Key"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-invalid={form.errors.header ? true : undefined}
                  className="font-mono"
                />
                {form.errors.header ? (
                  <p className="text-xs text-destructive">{form.errors.header}</p>
                ) : null}
              </div>
              <McpSecretField
                label="Custom header value"
                savedLine={headerSaved}
                action={form.headerAction}
                onAction={form.setHeaderAction}
                value={form.fields.headerValue}
                onChange={form.setHeaderValue}
              />
            </CollapsibleContent>
          </Collapsible>
        )}

        {keyOnly ? null : <McpTestResult test={form.test} />}
        {form.stepUp.pending ? <StepUpNotice onCancel={form.stepUp.cancel} /> : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-border/70 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 sm:pb-4">
        {keyOnly ? null : (
          <Button
            type="button"
            variant="outline"
            onClick={form.runTest}
            disabled={!form.canTest}
            className={cn(PILL_BUTTON, TOUCH_HIT)}
          >
            {form.test.status === "running" ? (
              <Loader2 className="animate-spin" aria-hidden />
            ) : (
              <Plug aria-hidden />
            )}
            Test connection
          </Button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={onCancel}
            className={cn(PILL_BUTTON, TOUCH_HIT, "font-medium")}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={!form.ready}
            aria-busy={form.saving || undefined}
            className={cn(PILL_BUTTON, TOUCH_HIT, "min-w-[5.5rem]")}
          >
            {form.saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {form.connectMode ? "Connect" : form.editing ? "Save" : "Add server"}
          </Button>
        </div>
      </div>
    </form>
  );
}
