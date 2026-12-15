import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, Lock, Route, ShieldCheck } from "lucide-react";

import { McpStatusDot } from "@/shared/ui/McpStatusDot";
import { DangerButton, InfoCard, ToggleSwitch } from "@/shared/ui/surfaces";
import { serverStatus } from "@/shared/lib/mcpStatus";
import { lastCheckedWhen, secretLine } from "@/features/plugins/lib/mcpServers";
import { authLabel, keyHeaderOf, type ServerPageModel } from "@/features/plugins/lib/serverPage";
import { AsideLine, AsideRows, SecurityRow } from "./AsideRows";

const TRANSPORT_LABEL = { streamable_http: "aside.transport.streamableHttp", sse: "aside.transport.sse" } as const;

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
  const { t } = useTranslation(["plugins", "common"]);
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
  const checked = server ? lastCheckedWhen(server.lastCheckedAt) : null;
  const takesKey = model.need === "key" || Boolean(entry?.key?.optional) || server?.authType === "header";
  // A server that holds a key says so (the bridge sends a secret only for one).
  const secret = server?.secret ?? null;
  const keyless = model.need === "free" && !entry?.key?.optional && server?.authType !== "token";

  return (
    <aside className="min-w-0 space-y-6">
      {server && status ? (
        <InfoCard title={t("aside.status")} className="[&>div:last-child]:mt-3">
          <AsideRows>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="text-[13.5px] font-medium text-foreground">{t("aside.onForAgents")}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{t("aside.offHint")}</p>
              </div>
              <ToggleSwitch
                checked={server.enabled}
                disabled={busy}
                onToggle={() => onSetEnabled(!server.enabled)}
                label={t("aside.onForAgentsNamed", { name: model.name })}
              />
            </div>
            <AsideLine label={t("aside.health")}>
              <span className="inline-flex items-center gap-1.5">
                <McpStatusDot status={status} />
                {status.label}
              </span>
            </AsideLine>
            <AsideLine label={t("aside.lastChecked")}>{checked ?? t("aside.never")}</AsideLine>
            {server.lastLatencyMs !== null ? <AsideLine label={t("aside.response")}>{t("aside.ms", { value: server.lastLatencyMs })}</AsideLine> : null}
            {server.oauth ? (
              <AsideLine label={t("aside.signIn")}>{server.oauth.state === "connected" ? t("aside.connected") : t("aside.needed")}</AsideLine>
            ) : null}
            {secret ? <AsideLine label={t("aside.key")}>{secretLine(secret)}</AsideLine> : null}
          </AsideRows>
        </InfoCard>
      ) : null}

      <InfoCard title={t("aside.connection")} className="[&>div:last-child]:mt-3">
        <AsideRows>
          {url ? (
            <div className="px-4 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] text-muted-foreground">{t("form.url")}</span>
                <button
                  type="button"
                  onClick={copy}
                  className="relative inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring after:absolute after:-inset-2 after:content-['']"
                >
                  {copied ? <Check className="h-3 w-3" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
                  {copied ? t("aside.copied") : t("common:actions.copy")}
                </button>
              </div>
              <p className="mt-1 break-all font-mono text-[12px] leading-relaxed text-foreground">{url}</p>
            </div>
          ) : null}
          {server?.transport ? <AsideLine label={t("aside.transportLabel")}>{t(TRANSPORT_LABEL[server.transport])}</AsideLine> : null}
          <AsideLine label={t("aside.auth")}>{authLabel(model)}</AsideLine>
          {takesKey ? (
            <AsideLine label={t("aside.sentAs")} mono>
              {keyHeaderOf(model)}
            </AsideLine>
          ) : null}
        </AsideRows>
      </InfoCard>

      <InfoCard title={t("aside.security")} className="[&>div:last-child]:mt-3">
        <AsideRows>
          <SecurityRow
            icon={ShieldCheck}
            title={t("aside.reviewTitle")}
            text={t("aside.reviewText")}
          />
          <SecurityRow
            icon={Route}
            title={t("aside.egressTitle")}
            text={model.host ? t("aside.egressTextHost", { host: model.host }) : t("aside.egressTextServer")}
          />
          <SecurityRow
            icon={Lock}
            title={keyless ? t("aside.nothingSecretTitle") : t("aside.secretsTitle")}
            text={keyless ? t("aside.nothingSecretText") : t("aside.secretsText")}
          />
        </AsideRows>
      </InfoCard>

      {server ? (
        <InfoCard
          title={t("common:actions.remove")}
          description={t(
            model.need === "key"
              ? "aside.removeKey"
              : model.need === "sign_in"
                ? "aside.removeSignIn"
                : "aside.removeSettings",
            { name: model.name },
          )}
          className="[&>div:last-child]:mt-3"
        >
          <DangerButton onClick={onRemove}>{t("aside.removeNamed", { name: model.name })}</DangerButton>
        </InfoCard>
      ) : null}
    </aside>
  );
}
