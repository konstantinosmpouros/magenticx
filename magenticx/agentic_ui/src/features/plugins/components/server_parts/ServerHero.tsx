import { useState } from "react";
import {
  ArrowUpRight,
  Globe,
  KeyRound,
  Loader2,
  LogIn,
  MoreHorizontal,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Trash2,
} from "lucide-react";

import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { McpIcon } from "@/shared/ui/mcp-icon";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { StatusChip, type StatusChipTone } from "@/shared/ui/status-chip";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { serverStatus, type McpServerStatus } from "@/shared/lib/mcpStatus";
import { cn } from "@/shared/lib/utils";
import { categoryLabel, connectAction } from "@/features/plugins/lib/mcpServers";
import { CATEGORY_ICON } from "@/features/plugins/lib/categoryIcons";
import { authLabel, type ServerPageModel } from "@/features/plugins/lib/serverPage";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";
import { PageChip } from "./PageChip";

const CHIP_TONE: Record<McpServerStatus["tone"], StatusChipTone> = {
  ok: "positive",
  attention: "warning",
  error: "destructive",
  neutral: "muted",
};

const MENU_ITEM = "min-h-9 gap-2.5 [@media(pointer:coarse)]:min-h-11";

export type ServerHeroActions = {
  /** Add a catalogue server (at once, by its key or its sign-in). */
  onAdd: () => void;
  /** Open the key dialog (add with a key, or replace the saved one). */
  onKey: () => void;
  onTest: () => void;
  onConnect: () => void;
  onEdit: () => void;
  onSetEnabled: (enabled: boolean) => void;
  onRemove: () => void;
};

/**
 * The head of an MCP server's page (plan 51): its logo, name and status, the
 * site it comes from, what it is (MCP server, category, how it signs in, web
 * search), and the one thing to do — Add / Sign in / Add with an API key
 * before it is added; once added, Test connection (or Sign in again when its
 * sign-in lapsed) and a ⋯ menu with the rest.
 */
export function ServerHero({
  model,
  busy,
  connecting,
  actions,
}: {
  model: ServerPageModel;
  /** A write or a test on this server is running. */
  busy: boolean;
  /** Its sign-in is running. */
  connecting: boolean;
  actions: ServerHeroActions;
}) {
  const { server, entry } = model;
  const status = server ? serverStatus(server) : null;
  const CategoryIcon = entry ? CATEGORY_ICON[entry.category] : null;
  return (
    <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
      <div className="flex min-w-0 flex-1 items-start gap-4">
        <McpServerTile host={model.host} name={model.name} size="xl" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="truncate text-2xl font-semibold tracking-tight text-foreground">{model.name}</h2>
            {status ? <StatusChip tone={CHIP_TONE[status.tone]} label={status.label} /> : null}
          </div>
          {model.host ? (
            <a
              href={`https://${model.host}`}
              target="_blank"
              rel="noreferrer noopener"
              referrerPolicy="no-referrer"
              className="mt-0.5 inline-flex items-center gap-0.5 rounded text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-ring"
            >
              {model.host}
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </a>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-1.5">
            <PageChip icon={McpIcon}>MCP server</PageChip>
            {entry && CategoryIcon ? <PageChip icon={CategoryIcon}>{categoryLabel(entry.category)}</PageChip> : null}
            <PageChip
              icon={model.need === "sign_in" ? LogIn : model.need === "key" ? KeyRound : undefined}
              className={model.need === "free" ? "bg-success/10 text-success ring-0" : undefined}
            >
              {model.need === "free" ? (entry?.key?.optional ? "Free · key optional" : "Free") : authLabel(model)}
            </PageChip>
            {/* A web search category already says it. */}
            {(server?.webSearch ?? entry?.webSearch) && entry?.category !== "search" ? (
              <PageChip icon={Globe}>Web search</PageChip>
            ) : null}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {server ? (
          <AddedActions model={model} busy={busy} connecting={connecting} actions={actions} />
        ) : (
          <AddActions model={model} busy={busy || connecting} actions={actions} />
        )}
      </div>
    </div>
  );
}

function AddActions({ model, busy, actions }: { model: ServerPageModel; busy: boolean; actions: ServerHeroActions }) {
  const { entry } = model;
  const primary = cn(PILL_BUTTON, TOUCH_HIT, "px-5 max-sm:flex-1");
  if (entry?.addedByUrl) {
    return (
      <Button type="button" onClick={actions.onAdd} disabled={busy} className={primary}>
        <Plus aria-hidden />
        Use the catalogue version
      </Button>
    );
  }
  if (model.need === "sign_in") {
    return (
      <Button type="button" onClick={actions.onAdd} disabled={busy} aria-busy={busy || undefined} className={primary}>
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <LogIn aria-hidden />}
        {busy ? `Waiting for ${model.name}` : `Sign in with ${model.name}`}
      </Button>
    );
  }
  if (model.need === "key") {
    return (
      <Button type="button" onClick={actions.onKey} disabled={busy} className={primary}>
        <KeyRound aria-hidden />
        Add with API key
      </Button>
    );
  }
  return (
    <>
      {entry?.key?.optional ? (
        <Button type="button" variant="outline" onClick={actions.onKey} disabled={busy} className={cn(PILL_BUTTON, TOUCH_HIT, "max-sm:flex-1")}>
          <KeyRound aria-hidden />
          Use a key
        </Button>
      ) : null}
      <Button type="button" onClick={actions.onAdd} disabled={busy} aria-busy={busy || undefined} className={primary}>
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />}
        {busy ? "Adding" : "Add"}
      </Button>
    </>
  );
}

function AddedActions({
  model,
  busy,
  connecting,
  actions,
}: {
  model: ServerPageModel;
  busy: boolean;
  connecting: boolean;
  actions: ServerHeroActions;
}) {
  const server = model.server;
  const [menuOpen, setMenuOpen] = useState(false);
  const touchMenuTrigger = useTouchMenuTrigger();
  if (!server) return null;
  const connect = connectAction(server);
  // A catalogue server takes a key when it needs one or offers one (optional).
  const takesKey = server.kind === "catalogue" && (server.key !== null || server.authType === "token" || server.authType === "header");
  const keyLabel = server.secret?.state === "saved" ? "Replace key" : "Add key";
  return (
    <>
      {connect ? (
        <Button type="button" onClick={actions.onConnect} disabled={connecting} aria-busy={connecting || undefined} className={cn(PILL_BUTTON, TOUCH_HIT, "max-sm:flex-1")}>
          {connecting ? <Loader2 className="animate-spin" aria-hidden /> : <LogIn aria-hidden />}
          {connecting ? "Waiting for sign-in" : connect === "connect" ? `Sign in with ${model.name}` : "Sign in again"}
        </Button>
      ) : (
        <Button type="button" variant="outline" onClick={actions.onTest} disabled={busy} aria-busy={busy || undefined} className={cn(PILL_BUTTON, TOUCH_HIT, "max-sm:flex-1")}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
          {busy ? "Testing" : "Test connection"}
        </Button>
      )}
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild {...touchMenuTrigger(() => setMenuOpen((open) => !open))}>
          <Button type="button" variant="outline" size="icon" aria-label={`More for ${model.name}`} className={cn("h-9 w-9 flex-none rounded-full", TOUCH_HIT)}>
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[13rem]">
          {connect ? (
            <DropdownMenuItem className={MENU_ITEM} onSelect={actions.onTest}>
              <RefreshCw aria-hidden />
              Test connection
            </DropdownMenuItem>
          ) : null}
          {server.authType === "oauth" && !connect ? (
            <DropdownMenuItem className={MENU_ITEM} onSelect={actions.onConnect}>
              <LogIn aria-hidden />
              Sign in again
            </DropdownMenuItem>
          ) : null}
          {takesKey ? (
            <DropdownMenuItem className={MENU_ITEM} onSelect={actions.onKey}>
              <KeyRound aria-hidden />
              {keyLabel}
            </DropdownMenuItem>
          ) : null}
          {server.kind === "remote" ? (
            <DropdownMenuItem className={MENU_ITEM} onSelect={actions.onEdit}>
              <Pencil aria-hidden />
              Edit
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem className={MENU_ITEM} onSelect={() => actions.onSetEnabled(!server.enabled)}>
            <Power aria-hidden />
            {server.enabled ? "Turn off for all agents" : "Turn on"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className={cn(MENU_ITEM, "text-destructive focus:text-destructive")} onSelect={actions.onRemove}>
            <Trash2 aria-hidden />
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
