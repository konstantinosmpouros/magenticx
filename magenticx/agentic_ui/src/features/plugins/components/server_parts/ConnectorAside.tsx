import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, FileClock, Lock, Route, ShieldCheck } from "lucide-react";

import { DangerButton, InfoCard } from "@/shared/ui/surfaces";
import { signsInWithAccount } from "@/shared/lib/connectors";
import { serverStatus } from "@/shared/lib/mcpStatus";
import type { McpServer } from "@/shared/lib/types";
import { accessLabel } from "@/features/plugins/lib/connectorAccess";
import { lastCheckedWhen, secretLine } from "@/features/plugins/lib/mcpServers";
import { authLabel, keyHeaderOf, type ServerPageModel } from "@/features/plugins/lib/serverPage";
import { AsideLine, AsideRows, SecurityRow } from "./AsideRows";
import { ConnectorActivity } from "./ConnectorActivity";

const TRANSPORT_LABEL = { streamable_http: "aside.transport.streamableHttp", sse: "aside.transport.sse" } as const;

/**
 * The side column of a connector's page: how it stands (whose account and what
 * it may do, or its key), what the agents last did there, where it connects when that is not a known service's
 * own sign-in, what keeps it safe, and the way out.
 */
export function ConnectorAside({
  model,
  userId,
  onRemove,
}: {
  model: ServerPageModel;
  userId: string | null;
  onRemove: (server: McpServer) => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const { server, entry, name } = model;
  const status = server ? serverStatus(server) : null;
  const account = server ? signsInWithAccount(server) : entry !== null && model.need === "sign_in";
  const secret = server?.secret ?? null;
  const keyless = model.need === "free" && !entry?.key?.optional && !secret;

  return (
    <aside className="min-w-0 space-y-6">
      {server && status ? (
        <InfoCard title={t(account ? "connectors.account" : "aside.status")} className="[&>div:last-child]:mt-3">
          <AsideRows>
            {server.oauth?.account ? <AsideLine label={t("connectors.signedInAs")}>{server.oauth.account}</AsideLine> : null}
            <AsideLine label={t(account ? "aside.signIn" : "aside.health")}>{status.label}</AsideLine>
            {server.oauth?.state === "connected" && server.oauth.access ? (
              <AsideLine label={t("connectors.accessLabel")}>{accessLabel(server.oauth.access)}</AsideLine>
            ) : null}
            {secret ? <AsideLine label={t("aside.key")}>{secretLine(secret)}</AsideLine> : null}
            <AsideLine label={t("aside.lastChecked")}>{lastCheckedWhen(server.lastCheckedAt) ?? t("aside.never")}</AsideLine>
          </AsideRows>
        </InfoCard>
      ) : null}

      {server ? <ConnectorActivity userId={userId} server={server} tools={model.tools} /> : null}

      {account ? null : <Connection model={model} />}

      <InfoCard title={t("aside.security")} className="[&>div:last-child]:mt-3">
        <AsideRows>
          {keyless ? (
            <SecurityRow icon={Lock} title={t("aside.nothingSecretTitle")} text={t("aside.nothingSecretText")} />
          ) : (
            <SecurityRow
              icon={Lock}
              title={t(model.need === "sign_in" ? "connectors.encryptedTitle" : "connectors.keyEncryptedTitle")}
              text={t("connectors.encryptedText")}
            />
          )}
          {account ? <SecurityRow icon={FileClock} title={t("connectors.endsTitle")} text={t(model.entry?.endsAtProvider === false ? "connectors.endsHereText" : "connectors.endsText", { name })} /> : null}
          <SecurityRow icon={ShieldCheck} title={t("aside.reviewTitle")} text={t("aside.reviewText")} />
          {account ? null : (
            <SecurityRow
              icon={Route}
              title={t("aside.egressTitle")}
              text={model.host ? t("aside.egressTextHost", { host: model.host }) : t("aside.egressTextServer")}
            />
          )}
        </AsideRows>
      </InfoCard>

      {server ? (
        <DangerButton onClick={() => onRemove(server)}>
          {t(account ? "connectors.disconnectNamed" : "aside.removeNamed", { name })}
        </DangerButton>
      ) : null}
    </aside>
  );
}

/** Where a connector is reached and how it is let in — the header a key goes in, never its value. */
function Connection({ model }: { model: ServerPageModel }) {
  const { t } = useTranslation(["plugins", "common"]);
  const { server, entry } = model;
  const url = server?.url ?? entry?.url ?? null;
  const takesKey = model.need === "key" || Boolean(entry?.key?.optional);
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
  return (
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
  );
}
