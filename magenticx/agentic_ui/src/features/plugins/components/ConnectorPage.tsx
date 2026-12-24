import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FileClock, Hand, Loader2, Lock, LogIn, MoreHorizontal, Plug, RefreshCw, SlidersHorizontal, Unplug } from "lucide-react";

import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { McpStatusDot } from "@/shared/ui/McpStatusDot";
import { DangerButton, InfoCard, ToggleSwitch } from "@/shared/ui/surfaces";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { serverStatus } from "@/shared/lib/mcpStatus";
import { cn } from "@/shared/lib/utils";
import type { PluginsMcp } from "@/features/plugins/hooks/usePluginsMcp";
import { accessLabel, accountLabel } from "@/features/plugins/lib/connectorAccess";
import { connectAction, lastCheckedWhen } from "@/features/plugins/lib/mcpServers";
import type { ServerPageModel } from "@/features/plugins/lib/serverPage";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";
import { McpToolChangeBanner } from "./mcp_parts/McpToolChangeBanner";
import { AsideLine, AsideRows, SecurityRow } from "./server_parts/AsideRows";
import { AccessChoice } from "./server_parts/AccessChoice";
import { ConnectorTools } from "./server_parts/ConnectorTools";

const MENU_ITEM = "min-h-9 gap-2.5 [@media(pointer:coarse)]:min-h-11";

/**
 * A connector's page (plan 53): the service, the user's sign-in, and what
 * holds for every agent — the switch for the whole of it, whether it may only
 * read or also change things, and a switch per tool. An agent's own page
 * takes tools away from that agent alone, out of what is left on here. Before
 * it is connected the same page lists the same tools and carries Connect.
 */
export default function ConnectorPage({ model, pmcp }: { model: ServerPageModel; pmcp: PluginsMcp }) {
  const { t } = useTranslation(["plugins", "common"]);
  const { server, entry, name, tools } = model;
  const { mcp } = pmcp;
  const [menuOpen, setMenuOpen] = useState(false);
  const touchMenuTrigger = useTouchMenuTrigger();
  const busy = server ? mcp.isBusy(server.id) : false;
  const connecting = pmcp.isConnecting(server?.id ?? entry?.id ?? "");
  const status = server ? serverStatus(server) : null;
  const reconnect = server ? connectAction(server) : null;
  const checked = server ? lastCheckedWhen(server.lastCheckedAt) : null;
  const levels = entry?.accessLevels ?? [];
  const signedIn = server?.oauth?.state === "connected";
  const access = signedIn ? (server?.oauth?.access ?? null) : null;
  // Before the sign-in an unreviewed service's tools are the ones its documentation names: maybe not all, so not counted.
  const documented = model.preview && !entry?.accessBySignIn;
  const bySignIn = entry?.accessBySignIn ?? false;
  const switchedOff = new Set(server?.disabledTools ?? []);
  const off = tools.filter((tool) => switchedOff.has(tool.name)).map((tool) => tool.name);

  return (
    <div className="space-y-8">
      {/* One line on a phone too; only Sign in again takes a line of its own there. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-4">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <McpServerTile host={model.host} name={name} size="xl" />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-2xl font-semibold tracking-tight text-foreground">{name}</h2>
            {status ? (
              <p
                className={cn(
                  "mt-0.5 flex items-center gap-1.5 text-[13px] text-muted-foreground",
                  status.tone === "attention" && "text-warning",
                  status.tone === "error" && "text-destructive",
                )}
              >
                <McpStatusDot status={status} className="size-1.5 shrink-0" />
                <span className="truncate">{status.tone === "ok" && server ? accountLabel(server, status.label) : status.label}</span>
              </p>
            ) : null}
          </div>
        </div>
        {server && reconnect ? (
          <Button type="button" onClick={() => pmcp.connect(server)} disabled={connecting} aria-busy={connecting || undefined} className={cn(PILL_BUTTON, TOUCH_HIT, "max-sm:order-last max-sm:w-full")}>
            {connecting ? <Loader2 className="animate-spin" aria-hidden /> : <LogIn aria-hidden />}
            {connecting ? t("hero.waitingSignIn") : reconnect === "connect" ? t("hero.signInWith", { name }) : t("hero.signInAgain")}
          </Button>
        ) : null}
        <div className="flex shrink-0 items-center gap-3">
          {server ? (
            <>
              <ToggleSwitch
                checked={server.enabled}
                disabled={busy}
                onToggle={() => void mcp.setEnabled(server, !server.enabled)}
                label={t("connectors.onInChats", { name })}
              />
              <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                <DropdownMenuTrigger asChild {...touchMenuTrigger(() => setMenuOpen((open) => !open))}>
                  <Button type="button" variant="outline" size="icon" aria-label={t("hero.moreFor", { name })} className={cn("h-9 w-9 flex-none rounded-full", TOUCH_HIT)}>
                    <MoreHorizontal aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[13rem]">
                  <DropdownMenuItem className={MENU_ITEM} onSelect={() => pmcp.test(server)}>
                    <RefreshCw aria-hidden />
                    {t("form.test")}
                  </DropdownMenuItem>
                  {reconnect ? null : (
                    <DropdownMenuItem className={MENU_ITEM} onSelect={() => pmcp.connect(server, undefined, true)}>
                      <LogIn aria-hidden />
                      {t("connectors.otherAccount")}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className={cn(MENU_ITEM, "text-destructive focus:text-destructive")} onSelect={() => pmcp.setRemoving(server)}>
                    <Unplug aria-hidden />
                    {t("connectors.disconnect")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          ) : entry && !entry.available ? (
            <span className="inline-flex h-9 items-center rounded-full border border-dashed border-border px-3.5 text-[13px] text-muted-foreground">
              {t("connectors.notYet")}
            </span>
          ) : entry ? (
            <Button type="button" onClick={() => pmcp.addEntry(entry)} disabled={connecting} aria-busy={connecting || undefined} className={cn(PILL_BUTTON, TOUCH_HIT, "px-5")}>
              {connecting ? <Loader2 className="animate-spin" aria-hidden /> : <Plug aria-hidden />}
              {connecting ? t("hero.waitingFor", { name }) : entry.addedByUrl ? t("hero.useCatalogue") : t("connectors.connect")}
            </Button>
          ) : null}
        </div>
      </div>

      {server?.pendingToolChange ? (
        <McpToolChangeBanner
          change={server.pendingToolChange}
          busy={busy}
          onAccept={() => void mcp.acceptToolChange(server)}
          onKeepDisabled={() => void mcp.setEnabled(server, false)}
        />
      ) : null}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-8">
          <InfoCard title={t("connectors.whatItDoes")} description={model.description} className="[&>div:last-child]:mt-3">
            <AsideRows>
              <SecurityRow icon={Hand} title={t("connectors.asksTitle")} text={t(bySignIn ? "connectors.asksReviewed" : "connectors.asksText")} />
              <SecurityRow icon={SlidersHorizontal} title={t("connectors.scopeTitle", { name })} text={t(levels.length ? "connectors.scopeLevels" : "connectors.scopeText", { name })} />
            </AsideRows>
          </InfoCard>

          <InfoCard
            title={t("connectors.included")}
            description={!tools.length ? (signedIn && access === "read" ? t("connectors.nothingRead", { name }) : t("connectors.toolsLater")) : documented ? t("connectors.includedDocs") : t("connectors.includedText")}
            headerAction={
              tools.length && !documented ? (
                <span className="pt-0.5 text-[13px] tabular-nums text-muted-foreground">{t("serverTools.count", { count: tools.length })}</span>
              ) : undefined
            }
            className="[&>div:last-child]:mt-3"
          >
            {server && signedIn && access ? (
              <div className="mb-4">
                <AccessChoice
                  levels={levels}
                  value={access}
                  disabled={busy || connecting}
                  onChange={(next) => (bySignIn ? pmcp.connect(server, next) : void mcp.setAccess(server, next))}
                />
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  {bySignIn ? t("connectors.accessSignIn", { name }) : t("connect.readByService", { name })}
                </p>
              </div>
            ) : null}
            {tools.length ? (
              <div>
                <ConnectorTools
                  name={name}
                  tools={tools}
                  partial={documented}
                  off={switchedOff}
                  onSwitch={signedIn && server ? (tool, on) => mcp.setToolEnabled(server, tool, on) : undefined}
                />
                {server && off.length ? (
                  <p className="mt-3 text-[13px] text-muted-foreground">
                    {t("connectors.someOff", { count: off.length })}{" "}
                    <button type="button" onClick={() => mcp.setToolEnabled(server, off, true)} className="rounded font-medium text-primary hover:underline focus-ring">
                      {t("connectors.turnAllOn")}
                    </button>
                  </p>
                ) : null}
              </div>
            ) : !signedIn && model.toolNames.length ? (
              // The provider lists its tools only to a signed-in account: a few of them, by what they do.
              <ul aria-label={t("serverTools.listLabel", { name })} className="flex flex-wrap gap-1.5">
                {model.toolNames.map((tool) => (
                  <li key={tool} className="max-w-full truncate rounded-full bg-muted px-2.5 py-1 text-[12px] text-muted-foreground ring-1 ring-inset ring-border/60">
                    {tool}
                  </li>
                ))}
              </ul>
            ) : null}
          </InfoCard>
        </div>

        <aside className="min-w-0 space-y-6">
          {server && status ? (
            <InfoCard title={t("connectors.account")} className="[&>div:last-child]:mt-3">
              <AsideRows>
                {server.oauth?.account ? <AsideLine label={t("connectors.signedInAs")}>{server.oauth.account}</AsideLine> : null}
                <AsideLine label={t("aside.signIn")}>{status.label}</AsideLine>
                {access ? <AsideLine label={t("connectors.accessLabel")}>{accessLabel(access)}</AsideLine> : null}
                <AsideLine label={t("aside.lastChecked")}>{checked ?? t("aside.never")}</AsideLine>
              </AsideRows>
            </InfoCard>
          ) : null}
          <InfoCard title={t("aside.security")} className="[&>div:last-child]:mt-3">
            <AsideRows>
              <SecurityRow icon={Lock} title={t("connectors.encryptedTitle")} text={t("connectors.encryptedText")} />
              <SecurityRow icon={FileClock} title={t("connectors.endsTitle")} text={t("connectors.endsText", { name })} />
            </AsideRows>
          </InfoCard>
          {server ? <DangerButton onClick={() => pmcp.setRemoving(server)}>{t("connectors.disconnectNamed", { name })}</DangerButton> : null}
        </aside>
      </div>
    </div>
  );
}
