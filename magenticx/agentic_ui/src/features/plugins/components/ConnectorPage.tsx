import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Globe, Hand, Search, SlidersHorizontal } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { InfoCard } from "@/shared/ui/surfaces";
import type { PluginsMcp } from "@/features/plugins/hooks/usePluginsMcp";
import { serverPageModel, type ServerPageModel } from "@/features/plugins/lib/serverPage";
import { McpServersError } from "./mcp_parts/McpServersStates";
import { McpToolChangeBanner } from "./mcp_parts/McpToolChangeBanner";
import { AsideRows, SecurityRow } from "./server_parts/AsideRows";
import { ConnectorAside } from "./server_parts/ConnectorAside";
import { ConnectorHero } from "./server_parts/ConnectorHero";
import { ConnectorIncluded } from "./server_parts/ConnectorIncluded";

/**
 * A connector's page (`/plugins/mcp/:serverId`, plans 53 and 58), the same for
 * every one: signed in to, opened with a key, open to all, or added by the
 * user with its URL. The service, its way in, and what holds for every agent —
 * the switch for the whole of it and a switch per tool (an agent's own page
 * takes tools away from that agent alone, out of what is left on here). One
 * the user does not have shows the same page with Connect or Add.
 */
export default function ConnectorPage({
  serverId,
  pmcp,
  onBack,
}: {
  serverId: string;
  pmcp: PluginsMcp;
  onBack: () => void;
}) {
  const { t } = useTranslation("plugins");
  const { mcp } = pmcp;
  const model = useMemo(
    () => (mcp.data ? serverPageModel(serverId, mcp.data.servers, mcp.data.catalogue) : null),
    [serverId, mcp.data],
  );

  if (!mcp.data) {
    return mcp.loading ? (
      <div aria-busy="true" aria-label={t("server.loading")} className="space-y-4">
        <div className="h-14 w-14 animate-pulse rounded-2xl bg-muted" />
        <div className="h-4 w-48 animate-pulse rounded bg-muted" />
        <div className="h-3 w-72 animate-pulse rounded bg-muted/70" />
      </div>
    ) : (
      <McpServersError onRetry={mcp.retry} />
    );
  }
  if (!model) {
    return (
      <div className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center">
        <p className="text-sm font-semibold text-foreground">{t("server.missingTitle")}</p>
        <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">{t("server.missingBody")}</p>
        <Button type="button" onClick={onBack} className="mt-4 h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold">
          <Search aria-hidden />
          {t("page.backToPlugins")}
        </Button>
      </div>
    );
  }
  return <Connector model={model} pmcp={pmcp} />;
}

function Connector({ model, pmcp }: { model: ServerPageModel; pmcp: PluginsMcp }) {
  const { t } = useTranslation("plugins");
  const { server, entry, name } = model;
  const { mcp } = pmcp;
  const reviewed = entry?.reviewed ?? false;
  const signsIn = entry !== null && model.need === "sign_in";
  return (
    <div className="space-y-8">
      <ConnectorHero model={model} pmcp={pmcp} />

      {server?.pendingToolChange ? (
        <McpToolChangeBanner
          change={server.pendingToolChange}
          busy={mcp.isBusy(server.id)}
          onAccept={() => void mcp.acceptToolChange(server)}
          onKeepDisabled={() => void mcp.setEnabled(server, false)}
        />
      ) : null}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-8">
          <InfoCard title={t("connectors.whatItDoes")} description={model.description} className="[&>div:last-child]:mt-3">
            <AsideRows>
              <SecurityRow icon={Hand} title={t("connectors.asksTitle")} text={t(reviewed ? "connectors.asksReviewed" : "connectors.asksText")} />
              {signsIn ? (
                <SecurityRow
                  icon={SlidersHorizontal}
                  title={t("connectors.scopeTitle", { name })}
                  text={t(
                    entry.repositoriesUrl ? "connectors.scopeRepositories" : entry.accessLevels.length ? "connectors.scopeLevels" : "connectors.scopeText",
                    { name },
                  )}
                />
              ) : null}
              {(server?.webSearch ?? entry?.webSearch) ? (
                <SecurityRow icon={Globe} title={t("form.webSearch")} text={t("form.webSearchHint")} />
              ) : null}
            </AsideRows>
          </InfoCard>
          <ConnectorIncluded model={model} pmcp={pmcp} />
        </div>
        <ConnectorAside model={model} userId={pmcp.userId} onRemove={pmcp.setRemoving} />
      </div>
    </div>
  );
}
