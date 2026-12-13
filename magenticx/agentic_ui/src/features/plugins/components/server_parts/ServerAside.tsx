import { useEffect, useState } from "react";
import { Check, Copy, Lock, Route, ShieldCheck } from "lucide-react";

import { McpStatusDot } from "@/shared/ui/McpStatusDot";
import { DangerButton, InfoCard, ToggleSwitch } from "@/shared/ui/surfaces";
import { serverStatus } from "@/shared/lib/mcpStatus";
import { lastCheckedLine, secretLine } from "@/features/plugins/lib/mcpServers";
import { authLabel, keyHeaderOf, type ServerPageModel } from "@/features/plugins/lib/serverPage";
import { AsideLine, AsideRows, SecurityRow } from "./AsideRows";

const TRANSPORT_LABEL = { streamable_http: "Streamable HTTP", sse: "Server-sent events" } as const;

/**
 * The side column of an MCP server's page (plan 51): its status once added
 * (on for agents, health, last checked, response time, its key or sign-in),
 * how it connects (URL, transport, auth, the header a key goes in — never a
 * value), what keeps it safe, and Remove.
 */
export function ServerAside({
  model,
  busy,
  onSetEnabled,
  onRemove,
}: {
  model: ServerPageModel;
  busy: boolean;
  onSetEnabled: (enabled: boolean) => void;
  onRemove: () => void;
}) {
  const { server, entry } = model;
  const url = server?.url ?? entry?.url ?? null;
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    if (!url) return;
    void navigator.clipboard
      ?.writeText(url)
      .then(() => setCopied(true))
      .catch(() => undefined);
  };
  const status = server ? serverStatus(server) : null;
  const checked = server ? lastCheckedLine(server.lastCheckedAt) : null;
  const takesKey = model.need === "key" || Boolean(entry?.key?.optional) || server?.authType === "header";
  // A server that holds a key says so (the bridge sends a secret only for one).
  const secret = server?.secret ?? null;
  const keyless = model.need === "free" && !entry?.key?.optional && server?.authType !== "token";

  return (
    <aside className="min-w-0 space-y-6">
      {server && status ? (
        <InfoCard title="Status" className="[&>div:last-child]:mt-3">
          <AsideRows>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="text-[13.5px] font-medium text-foreground">On for agents</p>
                <p className="mt-0.5 text-xs text-muted-foreground">Off keeps it added but out of every run.</p>
              </div>
              <ToggleSwitch
                checked={server.enabled}
                disabled={busy}
                onToggle={() => onSetEnabled(!server.enabled)}
                label={`${model.name} on for agents`}
              />
            </div>
            <AsideLine label="Health">
              <span className="inline-flex items-center gap-1.5">
                <McpStatusDot status={status} />
                {status.label}
              </span>
            </AsideLine>
            <AsideLine label="Last checked">{checked ? checked.replace(/^Checked /, "") : "Never"}</AsideLine>
            {server.lastLatencyMs !== null ? <AsideLine label="Response">{`${server.lastLatencyMs} ms`}</AsideLine> : null}
            {server.oauth ? (
              <AsideLine label="Sign-in">{server.oauth.state === "connected" ? "Connected" : "Needed"}</AsideLine>
            ) : null}
            {secret ? <AsideLine label="Key">{secretLine(secret)}</AsideLine> : null}
          </AsideRows>
        </InfoCard>
      ) : null}

      <InfoCard title="Connection" className="[&>div:last-child]:mt-3">
        <AsideRows>
          {url ? (
            <div className="px-4 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] text-muted-foreground">URL</span>
                <button
                  type="button"
                  onClick={copy}
                  className="relative inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring after:absolute after:-inset-2 after:content-['']"
                >
                  {copied ? <Check className="h-3 w-3" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
              <p className="mt-1 break-all font-mono text-[12px] leading-relaxed text-foreground">{url}</p>
            </div>
          ) : null}
          {server?.transport ? <AsideLine label="Transport">{TRANSPORT_LABEL[server.transport]}</AsideLine> : null}
          <AsideLine label="Auth">{authLabel(model)}</AsideLine>
          {takesKey ? (
            <AsideLine label="Sent as" mono>
              {keyHeaderOf(model)}
            </AsideLine>
          ) : null}
        </AsideRows>
      </InfoCard>

      <InfoCard title="Security" className="[&>div:last-child]:mt-3">
        <AsideRows>
          <SecurityRow
            icon={ShieldCheck}
            title="Tool changes need your review"
            text="If the server's tools change, they stop until you accept the new set."
          />
          <SecurityRow
            icon={Route}
            title="Egress through our proxy"
            text={`Calls leave only through our egress proxy, to ${model.host ?? "the server"} and nowhere private.`}
          />
          <SecurityRow
            icon={Lock}
            title={keyless ? "Nothing secret to store" : "Secrets stay in the bridge"}
            text={keyless ? "It needs no key or sign-in from you." : "Encrypted at rest and never shown to an agent or a model."}
          />
        </AsideRows>
      </InfoCard>

      {server ? (
        <InfoCard
          title="Remove"
          description={`Takes ${model.name} off every agent and deletes its saved ${
            model.need === "key" ? "key" : model.need === "sign_in" ? "sign-in" : "settings"
          }.`}
          className="[&>div:last-child]:mt-3"
        >
          <DangerButton onClick={onRemove}>Remove {model.name}</DangerButton>
        </InfoCard>
      ) : null}
    </aside>
  );
}
