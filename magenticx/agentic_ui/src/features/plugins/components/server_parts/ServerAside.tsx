import { useEffect, useState, type ReactNode } from "react";
import { Check, Copy, Lock, Route, ShieldCheck } from "lucide-react";

import { McpStatusDot } from "@/shared/ui/McpStatusDot";
import { DangerButton, InfoCard, SoftPanel, ToggleSwitch } from "@/shared/ui/surfaces";
import { serverStatus } from "@/shared/lib/mcpStatus";
import { cn } from "@/shared/lib/utils";
import { lastCheckedLine, secretLine } from "@/features/plugins/lib/mcpServers";
import { authLabel, keyHeaderOf, type ServerPageModel } from "@/features/plugins/lib/serverPage";

/** The aside's rows: one quiet group, a hairline between rows. */
function Rows({ children }: { children: ReactNode }) {
  return <SoftPanel className="divide-y divide-border/40 overflow-hidden">{children}</SoftPanel>;
}

function Line({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5">
      <span className="shrink-0 text-[13px] text-muted-foreground">{label}</span>
      <span className={cn("min-w-0 truncate text-right text-[13px] font-medium text-foreground", mono && "font-mono text-[12px]")}>
        {children}
      </span>
    </div>
  );
}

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
          <Rows>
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
            <Line label="Health">
              <span className="inline-flex items-center gap-1.5">
                <McpStatusDot status={status} />
                {status.label}
              </span>
            </Line>
            <Line label="Last checked">{checked ? checked.replace(/^Checked /, "") : "Never"}</Line>
            {server.lastLatencyMs !== null ? <Line label="Response">{`${server.lastLatencyMs} ms`}</Line> : null}
            {server.oauth ? (
              <Line label="Sign-in">{server.oauth.state === "connected" ? "Connected" : "Needed"}</Line>
            ) : null}
            {secret ? <Line label="Key">{secretLine(secret)}</Line> : null}
          </Rows>
        </InfoCard>
      ) : null}

      <InfoCard title="Connection" className="[&>div:last-child]:mt-3">
        <Rows>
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
          {server?.transport ? <Line label="Transport">{TRANSPORT_LABEL[server.transport]}</Line> : null}
          <Line label="Auth">{authLabel(model)}</Line>
          {takesKey ? (
            <Line label="Sent as" mono>
              {keyHeaderOf(model)}
            </Line>
          ) : null}
        </Rows>
      </InfoCard>

      <InfoCard title="Security" className="[&>div:last-child]:mt-3">
        <Rows>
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
        </Rows>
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

function SecurityRow({ icon: Icon, title, text }: { icon: typeof Lock; title: string; text: string }) {
  return (
    <div className="flex items-start gap-3 px-4 py-3">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-foreground">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{text}</p>
      </div>
    </div>
  );
}
