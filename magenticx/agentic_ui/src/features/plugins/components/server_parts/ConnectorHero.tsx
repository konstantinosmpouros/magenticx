import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BadgeCheck, FolderGit2, KeyRound, Loader2, LogIn, MoreHorizontal, Pencil, Plug, Plus, RefreshCw, Trash2, Unplug } from "lucide-react";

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
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { signsInWithAccount } from "@/shared/lib/connectors";
import { serverStatus } from "@/shared/lib/mcpStatus";
import type { McpCatalogueEntry, McpServer } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import type { PluginsMcp } from "@/features/plugins/hooks/usePluginsMcp";
import { connectorLine } from "@/features/plugins/lib/connectorAccess";
import { connectAction } from "@/features/plugins/lib/mcpServers";
import type { ServerPageModel } from "@/features/plugins/lib/serverPage";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";

const MENU_ITEM = "min-h-9 gap-2.5 [@media(pointer:coarse)]:min-h-11";
const PRIMARY = cn(PILL_BUTTON, TOUCH_HIT);

/**
 * The head of a connector's page: its logo, name and how it stands, then what
 * there is to do. The user's: its way in when that is missing (sign in, add
 * the key), the switch for every agent, and a ⋯ menu with the rest. Not theirs
 * yet: Connect, or Add for one that asks for nothing.
 */
export function ConnectorHero({ model, pmcp }: { model: ServerPageModel; pmcp: PluginsMcp }) {
  const { server, entry, name } = model;
  const status = server ? serverStatus(server) : null;
  const line = server ? connectorLine(server) : null;
  return (
    // One line on a phone too; only the way in takes a line of its own there.
    <div className="flex flex-wrap items-center gap-x-3 gap-y-4">
      <div className="flex min-w-0 flex-1 items-center gap-4">
        <McpServerTile host={model.host} name={name} size="xl" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-2xl font-semibold tracking-tight text-foreground">{name}</h2>
          {status && line ? (
            <p className={cn("mt-0.5 flex items-center gap-1.5 text-[13px] text-muted-foreground", line.tone)}>
              <McpStatusDot status={status} className="size-1.5 shrink-0" />
              <span className="min-w-0 break-words sm:truncate">{line.text}</span>
            </p>
          ) : null}
        </div>
      </div>
      {server ? <YoursActions server={server} name={name} entry={entry} pmcp={pmcp} /> : entry ? <AddActions entry={entry} pmcp={pmcp} /> : null}
    </div>
  );
}

function AddActions({ entry, pmcp }: { entry: McpCatalogueEntry; pmcp: PluginsMcp }) {
  const { t } = useTranslation("plugins");
  if (!entry.available) {
    return (
      <span className="inline-flex h-9 items-center rounded-full border border-dashed border-border px-3.5 text-[13px] text-muted-foreground">
        {t("connectors.notYet")}
      </span>
    );
  }
  const connecting = pmcp.isConnecting(entry.id);
  const busy = connecting || pmcp.catalogueAdd.addingId === entry.id;
  const free = entry.authType === "none" || Boolean(entry.key?.optional);
  const label = connecting
    ? t("hero.waitingFor", { name: entry.name })
    : busy
      ? t("hero.adding")
      : entry.addedByUrl
        ? t("hero.useCatalogue")
        : t(free ? "add.label" : "connectors.connect");
  return (
    <div className="flex shrink-0 items-center gap-2">
      {entry.key?.optional && !entry.addedByUrl ? (
        <Button type="button" variant="outline" onClick={() => pmcp.setDialog({ kind: "key", entry, server: null })} disabled={busy} className={PRIMARY}>
          <KeyRound aria-hidden />
          {t("hero.useKey")}
        </Button>
      ) : null}
      <Button type="button" onClick={() => pmcp.addEntry(entry)} disabled={busy} aria-busy={busy || undefined} className={cn(PRIMARY, "px-5")}>
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : free ? <Plus aria-hidden /> : <Plug aria-hidden />}
        {label}
      </Button>
    </div>
  );
}

function YoursActions({
  server,
  name,
  entry,
  pmcp,
}: {
  server: McpServer;
  name: string;
  entry: McpCatalogueEntry | null;
  pmcp: PluginsMcp;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const [menuOpen, setMenuOpen] = useState(false);
  const touchMenuTrigger = useTouchMenuTrigger();
  const { mcp } = pmcp;
  const busy = mcp.isBusy(server.id);
  const connecting = pmcp.isConnecting(server.id);
  const reconnect = connectAction(server);
  const account = signsInWithAccount(server);
  // One added by the URL of a connector we list can become ours, with its key and its choices.
  const listed = mcp.data?.catalogue.find((row) => row.addedByUrl && row.addedServerId === server.id) ?? null;
  // One we list takes a key when it needs one or offers one; the key of one added by URL is in its form.
  const takesKey = entry !== null && (server.key !== null || server.authType === "token" || server.authType === "header");
  const keyMissing = server.secret?.state === "missing";
  return (
    <>
      {reconnect ? (
        <Button type="button" onClick={() => pmcp.connect(server)} disabled={connecting} aria-busy={connecting || undefined} className={cn(PRIMARY, "max-sm:order-last max-sm:w-full")}>
          {connecting ? <Loader2 className="animate-spin" aria-hidden /> : <LogIn aria-hidden />}
          {connecting ? t("hero.waitingSignIn") : reconnect === "connect" ? t("hero.signInWith", { name }) : t("hero.signInAgain")}
        </Button>
      ) : keyMissing ? (
        <Button
          type="button"
          onClick={() => pmcp.setDialog(entry ? { kind: "key", entry, server } : { kind: "edit", server })}
          className={cn(PRIMARY, "max-sm:order-last max-sm:w-full")}
        >
          <KeyRound aria-hidden />
          {t("needs.actions.addKey")}
        </Button>
      ) : entry?.repositoriesUrl ? (
        <Button asChild variant="outline" className={cn(PRIMARY, "max-sm:order-last max-sm:w-full")}>
          <a href={entry.repositoriesUrl} target="_blank" rel="noopener noreferrer">
            <FolderGit2 aria-hidden />
            {t("connectors.chooseRepositories")}
          </a>
        </Button>
      ) : null}
      <div className="flex shrink-0 items-center gap-3">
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
            {server.authType === "oauth" && !reconnect ? (
              <DropdownMenuItem className={MENU_ITEM} onSelect={() => pmcp.connect(server, undefined, account || undefined)}>
                <LogIn aria-hidden />
                {t(account ? "connectors.otherAccount" : "hero.signInAgain")}
              </DropdownMenuItem>
            ) : null}
            {takesKey && !keyMissing ? (
              <DropdownMenuItem className={MENU_ITEM} onSelect={() => pmcp.setDialog({ kind: "key", entry, server })}>
                <KeyRound aria-hidden />
                {t(server.secret?.state === "saved" ? "hero.replaceKey" : "needs.actions.addKey")}
              </DropdownMenuItem>
            ) : null}
            {listed ? (
              <DropdownMenuItem className={MENU_ITEM} onSelect={() => pmcp.addEntry(listed)}>
                <BadgeCheck aria-hidden />
                {t("hero.useCatalogue")}
              </DropdownMenuItem>
            ) : null}
            {server.kind === "remote" ? (
              <DropdownMenuItem className={MENU_ITEM} onSelect={() => pmcp.setDialog({ kind: "edit", server })}>
                <Pencil aria-hidden />
                {t("common:actions.edit")}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem className={cn(MENU_ITEM, "text-destructive focus:text-destructive")} onSelect={() => pmcp.setRemoving(server)}>
              {account ? <Unplug aria-hidden /> : <Trash2 aria-hidden />}
              {account ? t("connectors.disconnect") : t("common:actions.remove")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );
}
