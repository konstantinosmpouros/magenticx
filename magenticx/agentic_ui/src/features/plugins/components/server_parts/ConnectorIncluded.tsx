import { useTranslation } from "react-i18next";

import { InfoCard } from "@/shared/ui/surfaces";
import type { PluginsMcp } from "@/features/plugins/hooks/usePluginsMcp";
import type { ServerPageModel } from "@/features/plugins/lib/serverPage";
import { AccessChoice } from "./AccessChoice";
import { ConnectorTools } from "./ConnectorTools";

/**
 * "What's included" on a connector's page: its tools, by what they do, each
 * with its switch for every agent once the connector works; where the user can
 * choose, whether it may only read or also change things. Before that, the
 * tools it is known to have, or a line saying when the list comes.
 */
export function ConnectorIncluded({ model, pmcp }: { model: ServerPageModel; pmcp: PluginsMcp }) {
  const { t } = useTranslation("plugins");
  const { server, entry, name, tools } = model;
  const { mcp } = pmcp;
  const bySignIn = entry?.accessBySignIn ?? false;
  const reviewed = entry?.reviewed ?? false;
  const signedIn = server?.oauth?.state === "connected";
  const access = signedIn ? (server?.oauth?.access ?? null) : null;
  const reviewing = Boolean(server?.pendingToolChange) || server?.health === "changed";
  // Before the sign-in an unreviewed service's tools are the ones its documentation names: maybe not all, so not counted.
  const documented = model.preview && model.need === "sign_in" && !reviewed;
  const switchedOff = new Set(server?.disabledTools ?? []);
  const off = tools.filter((tool) => switchedOff.has(tool.name)).map((tool) => tool.name);

  const about = () => {
    if (reviewing) return t("serverTools.onHoldDescription");
    if (tools.length) {
      if (documented) return t("connectors.includedDocs");
      return t(server || model.need === "sign_in" ? "connectors.includedText" : "serverTools.preview");
    }
    if (access === "read") return t("connectors.nothingRead", { name });
    if (server && !model.preview) return t("serverTools.emptyAdded");
    if (model.toolNames.length) return t("connectors.toolsLater");
    return t(model.need === "sign_in" ? "serverTools.emptySignIn" : "serverTools.emptyAdd");
  };

  return (
    <InfoCard
      title={t("connectors.included")}
      description={about()}
      headerAction={
        tools.length && !documented ? (
          <span className="pt-0.5 text-[13px] tabular-nums text-muted-foreground">{t("serverTools.count", { count: tools.length })}</span>
        ) : undefined
      }
      className="[&>div:last-child]:mt-3"
    >
      {server && access ? (
        <div className="mb-4">
          <AccessChoice
            levels={entry?.accessLevels ?? []}
            value={access}
            disabled={mcp.isBusy(server.id) || pmcp.isConnecting(server.id)}
            onChange={(next) => (bySignIn ? pmcp.connect(server, next) : void mcp.setAccess(server, next))}
          />
          {bySignIn || !reviewed ? (
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              {bySignIn ? t("connectors.accessSignIn", { name }) : t("connect.readByService", { name })}
            </p>
          ) : null}
        </div>
      ) : null}
      {tools.length ? (
        <div className={reviewing ? "opacity-60" : undefined}>
          <ConnectorTools
            name={name}
            tools={tools}
            partial={documented}
            off={switchedOff}
            onSwitch={server && !model.preview && !reviewing ? (tool, on) => mcp.setToolEnabled(server, tool, on) : undefined}
          />
          {server && off.length && !reviewing ? (
            <p className="mt-3 text-[13px] text-muted-foreground">
              {t("connectors.someOff", { count: off.length })}{" "}
              <button type="button" onClick={() => mcp.setToolEnabled(server, off, true)} className="rounded font-medium text-primary hover:underline focus-ring">
                {t("connectors.turnAllOn")}
              </button>
            </p>
          ) : null}
        </div>
      ) : model.toolNames.length ? (
        // Its whole list comes later: a few of them, by name.
        <ul aria-label={t("serverTools.listLabel", { name })} className="flex flex-wrap gap-1.5">
          {model.toolNames.map((tool) => (
            <li key={tool} className="max-w-full truncate rounded-full bg-muted px-2.5 py-1 text-[12px] text-muted-foreground ring-1 ring-inset ring-border/60">
              {tool}
            </li>
          ))}
        </ul>
      ) : null}
    </InfoCard>
  );
}
