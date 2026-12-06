import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  Command,
  Loader2,
  RotateCw,
  Trash2,
  Wrench,
} from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { serverHost, serverStatus } from "@/shared/lib/mcpStatus";
import { HelpTip } from "@/shared/ui/help-tip";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { McpStatusDot } from "@/shared/ui/McpStatusDot";
import { Skeleton } from "@/shared/ui/skeleton";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import type { AgentDraftSubAgent, BuiltinToolInfo } from "@/shared/lib/types";
import { ROOT_UID, fieldId } from "@/features/agents/lib/agentIssues";
import {
  serverBlock,
  visibleServers,
  type McpToolShow,
  type VisibleServer,
} from "@/features/agents/lib/builderMcpTools";
import { useBuilder } from "../builderContext";
import { EmptyNote, FieldIssues, ICON_BUTTON } from "./fields";
import { ToolsSearchBar } from "./ToolsFilter";

/** Tools listed in a closed-up server card before "Show all N tools". */
const FIRST_TOOLS = 5;

const EYEBROW = "text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground";

/**
 * The main agent's Tools tab: the tools of the user's own MCP servers, each
 * switched on or off for this agent, and the built-ins every agent has.
 *
 * MCP tools start off. What is switched here is kept in builder state — not in
 * the draft or its YAML — and saved after the agent itself as this user's
 * per-agent choices (`lib/builderMcpTools.ts` says why). Each server is a card
 * like on the Plugins page: logo with its status dot, "host · 3 of 46 on", one
 * switch for the whole server and an arrow that opens its tools. A server that
 * needs a sign-in or a key, is off, or can't be reached says so and links to
 * Plugins; its tools can't be switched until it works.
 *
 * MCP tools an imported definition declares in `tools:` stay listed under
 * "In the definition", where they can be removed as before. Sub-agents keep
 * their own form (SubagentForm); this tab is the main agent's only.
 */
export function ToolsSection() {
  const { draft, dispatch, catalogs, issuesFor, mcp } = useBuilder();
  const issues = issuesFor(ROOT_UID, "tools");
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<McpToolShow>("all");
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set());

  const shown = useMemo(
    () => visibleServers(mcp.servers, { query, show, servers: picked }),
    [mcp.servers, query, show, picked],
  );
  const shownTools = shown.reduce((sum, entry) => sum + entry.visible.length, 0);
  const filterWords = [
    show === "on" ? "Showing tools that are on" : show === "off" ? "Showing tools that are off" : null,
    picked.size
      ? mcp.servers
          .filter((entry) => picked.has(entry.server.id))
          .map((entry) => entry.server.name)
          .join(", ")
      : null,
  ].filter(Boolean);

  const toggleOpen = (id: string) =>
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const openPlugins = (event: MouseEvent) => {
    event.preventDefault();
    mcp.openPlugins();
  };

  return (
    <div data-tour="agent-tools" className="flex flex-col gap-4">
      {mcp.saveFailed ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-destructive/40 bg-destructive/[0.06] px-4 py-3"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0 text-destructive" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold text-foreground">
              The agent is saved, but these tool choices aren&apos;t yet
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              Until they are, its MCP tools stay as they were.
            </p>
          </div>
          <button
            type="button"
            onClick={mcp.onRetry}
            disabled={mcp.retrying}
            className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-ring disabled:opacity-60 [@media(pointer:coarse)]:min-h-11"
          >
            {mcp.retrying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <RotateCw className="h-3.5 w-3.5" aria-hidden />
            )}
            Retry
          </button>
        </div>
      ) : null}

      <div>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="text-[15px] font-semibold text-foreground">Tools</h3>
            <HelpTip label="Tools" contentClassName={PREMIUM_MENU_CLASS}>
              <p>
                Tools come from the MCP servers you add in Plugins. What you switch on here is saved
                for you, for this agent, once it is created or committed. It is not written into the
                agent&apos;s definition, so a shared or exported agent never points at your servers.
              </p>
            </HelpTip>
          </div>
          <span className="flex-shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium tabular-nums text-primary">
            {mcp.onCount} on
          </span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Your MCP servers&apos; tools start off. Switch on the ones this agent may use. They&apos;re
          saved with the agent and show up in Approvals.
        </p>
      </div>
      <div id={fieldId(ROOT_UID, "tools")} tabIndex={-1} className="focus-visible:outline-none">
        <FieldIssues issues={issues} />
      </div>

      {mcp.servers.length ? (
        <ToolsSearchBar
          query={query}
          onQuery={setQuery}
          show={show}
          onShow={setShow}
          servers={mcp.servers}
          picked={picked}
          onPicked={setPicked}
        />
      ) : null}

      {filterWords.length ? (
        <div className="-mt-1 flex items-baseline justify-between gap-3 px-1 text-xs">
          <p className="min-w-0 text-muted-foreground">
            {filterWords.join(" · ")} · {shownTools} tool{shownTools === 1 ? "" : "s"}
          </p>
          <button
            type="button"
            onClick={() => {
              setShow("all");
              setPicked(new Set());
            }}
            className="flex-shrink-0 font-medium text-primary hover:underline focus-ring"
          >
            Clear
          </button>
        </div>
      ) : null}

      <section aria-label="MCP servers" className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3 px-1">
          <p className={EYEBROW}>MCP servers</p>
          {mcp.servers.length ? (
            <p className="text-xs tabular-nums text-muted-foreground">{mcp.servers.length} added</p>
          ) : null}
        </div>
        {mcp.loading ? (
          <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading your MCP servers">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[4.25rem] rounded-2xl" />
            ))}
          </div>
        ) : mcp.failed ? (
          <EmptyNote>
            Your MCP servers couldn&apos;t be loaded.{" "}
            <button type="button" onClick={mcp.retry} className="font-medium text-primary hover:underline focus-ring">
              Try again
            </button>
          </EmptyNote>
        ) : !mcp.servers.length ? (
          <EmptyNote>
            You haven&apos;t added an MCP server yet. Add one in{" "}
            <a href={mcp.pluginsHref} onClick={openPlugins} className="font-medium text-primary hover:underline focus-ring">
              Plugins → MCP servers
            </a>
            , then switch its tools on here.
          </EmptyNote>
        ) : !shown.length ? (
          <EmptyNote>{query.trim() ? `No tool matches “${query.trim()}”.` : "No tool fits these filters."}</EmptyNote>
        ) : (
          <ul className="flex flex-col gap-2">
            {shown.map((entry) => (
              <ServerCard
                key={entry.server.id}
                entry={entry}
                query={query}
                open={entry.narrowed || openIds.has(entry.server.id)}
                onToggleOpen={() => toggleOpen(entry.server.id)}
                onSetTools={mcp.setToolsOn}
                pluginsHref={mcp.pluginsHref}
                onOpenPlugins={openPlugins}
              />
            ))}
          </ul>
        )}
      </section>

      {draft.tools.length ? (
        <DeclaredTools
          keys={draft.tools}
          subagents={draft.subagents}
          onRemove={(key) => dispatch({ type: "remove-tool", key })}
        />
      ) : null}

      <section aria-label="Built-in tools" className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3 px-1">
          <p className={EYEBROW}>Built-in</p>
          <p className="text-xs text-muted-foreground">always on</p>
        </div>
        <BuiltinsCard builtins={catalogs.builtins} />
      </section>

      <p className="px-1 text-xs leading-relaxed text-muted-foreground">
        Add or remove servers in{" "}
        <a href={mcp.pluginsHref} onClick={openPlugins} className="font-medium text-foreground/90 hover:underline focus-ring">
          Plugins → MCP servers
        </a>
        .
      </p>
    </div>
  );
}

/** One of the user's servers: its header (logo, name, state, switch, arrow), and its tools when open. */
function ServerCard({
  entry,
  query,
  open,
  onToggleOpen,
  onSetTools,
  pluginsHref,
  onOpenPlugins,
}: {
  entry: VisibleServer;
  query: string;
  open: boolean;
  onToggleOpen: () => void;
  onSetTools: (keys: string[], on: boolean) => void;
  pluginsHref: string;
  onOpenPlugins: (event: MouseEvent) => void;
}) {
  const reduceMotion = useReducedMotion();
  const [showAll, setShowAll] = useState(false);
  const { server, tools, on } = entry;
  const block = serverBlock(server);
  const host = serverHost(server.url);
  const total = tools.length;
  const state = on === 0 ? "off" : on === total ? "on" : "some";
  // Narrowed by a search or filter, every match shows; else the first few.
  const list = entry.narrowed || showAll ? entry.visible : entry.visible.slice(0, FIRST_TOOLS);
  const hidden = entry.visible.length - list.length;
  const panelId = `mcp-server-tools-${server.id}`;

  return (
    <li className="overflow-hidden rounded-2xl border border-border/60 bg-background/50">
      <div className="flex items-center gap-3 px-3.5 py-3">
        <span className="relative flex-shrink-0">
          <McpServerTile host={server.logoHost} name={server.name} />
          <McpStatusDot status={block?.status ?? serverStatus(server)} overlay />
        </span>
        <button
          type="button"
          onClick={onToggleOpen}
          aria-expanded={open}
          aria-controls={panelId}
          className="min-w-0 flex-1 rounded-md text-left focus-ring"
        >
          <span className="block truncate text-sm font-semibold text-foreground">{server.name}</span>
          {!block ? (
            <span className="block truncate text-xs text-muted-foreground">
              {host ? `${host} · ` : ""}
              <span className="tabular-nums">
                {on} of {total} on
              </span>
            </span>
          ) : null}
        </button>
        <ServerSwitch
          state={state}
          disabled={Boolean(block) || total === 0}
          label={`${server.name}: ${state === "on" ? "switch every tool off" : "switch every tool on"}`}
          onToggle={() =>
            onSetTools(
              tools.map((item) => item.key),
              state !== "on",
            )
          }
        />
        <button
          type="button"
          onClick={onToggleOpen}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={`${open ? "Hide" : "Show"} ${server.name}'s tools`}
          className={ICON_BUTTON}
        >
          <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </div>
      {block ? (
        // The status word and its fix sit under the name, outside the open button: a link in a button is invalid.
        <p className="-mt-2 flex flex-wrap items-center gap-x-1.5 pb-3 pl-[3.875rem] pr-3.5 text-xs">
          <span
            className={cn(
              "font-medium",
              block.status.tone === "attention" && "text-warning",
              block.status.tone === "error" && "text-destructive",
              block.status.tone === "neutral" && "text-muted-foreground",
              block.status.tone === "ok" && "text-success",
            )}
          >
            {block.label}
          </span>
          <span className="text-muted-foreground" aria-hidden>
            ·
          </span>
          <a
            href={pluginsHref}
            onClick={onOpenPlugins}
            className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline focus-ring"
          >
            {block.action === "connect" ? "Connect" : "Open Plugins"}
            <ArrowUpRight className="h-3 w-3" aria-hidden />
          </a>
        </p>
      ) : null}
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={panelId}
            initial={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
            animate={reduceMotion ? { opacity: 1 } : { height: "auto", opacity: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0, transition: { duration: 0.14 } }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden"
          >
            {total === 0 ? (
              <p className="border-t border-border/40 px-4 py-3 text-xs text-muted-foreground">
                This server offers no tools yet.
              </p>
            ) : (
              <ul className="divide-y divide-border/40 border-t border-border/40">
                {list.map((item) => (
                  <li key={item.key} className="flex items-center gap-3 px-4 py-2.5">
                    <div className="min-w-0 flex-1">
                      <code className="block break-all font-mono text-[13px] font-semibold text-foreground">
                        <Highlight text={item.tool.name} query={query} />
                      </code>
                      {item.tool.description ? (
                        <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground" title={item.tool.description}>
                          <Highlight text={item.tool.description} query={query} />
                        </p>
                      ) : null}
                    </div>
                    <ToggleSwitch
                      checked={item.on}
                      disabled={Boolean(block)}
                      onToggle={() => onSetTools([item.key], !item.on)}
                      label={`${item.tool.name}: ${item.on ? "on" : "off"} for this agent`}
                      size="sm"
                    />
                  </li>
                ))}
                {hidden > 0 ? (
                  <li>
                    <button
                      type="button"
                      onClick={() => setShowAll(true)}
                      className="w-full px-4 py-2.5 text-left text-xs font-medium text-primary transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring [@media(pointer:coarse)]:min-h-11"
                    >
                      Show all {entry.visible.length} tools
                    </button>
                  </li>
                ) : null}
              </ul>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  );
}

/**
 * The whole-server switch: on when every tool is, off when none is, and a
 * half-filled track with the knob in the middle when only some are
 * (`aria-checked="mixed"`). Custom because the shared ToggleSwitch has two
 * states only; it copies that switch's `sm` look so the two read as one.
 * Toggling a partial server switches every tool on.
 */
function ServerSwitch({
  state,
  disabled,
  label,
  onToggle,
}: {
  state: "on" | "some" | "off";
  disabled: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={state === "on" ? true : state === "some" ? "mixed" : false}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        "relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors focus-ring focus-visible:ring-offset-1 after:absolute after:-inset-3 after:content-['']",
        state === "on" ? "bg-primary" : state === "some" ? "bg-primary/45" : "bg-muted ring-1 ring-inset ring-border",
        disabled && "cursor-not-allowed opacity-50",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "inline-block h-4 w-4 transform rounded-full bg-background shadow transition-transform",
          state === "on" ? "translate-x-4" : state === "some" ? "translate-x-2.5" : "translate-x-0.5",
        )}
      />
    </button>
  );
}

/** The search's match in a tool's name or description, marked. */
function Highlight({ text, query }: { text: string; query: string }): ReactNode {
  const q = query.trim().toLowerCase();
  const at = q ? text.toLowerCase().indexOf(q) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-primary/20 px-px text-foreground">{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

/**
 * MCP tools the definition itself names in `tools:` (an imported YAML): they
 * load with the agent, so they stay listed and removable, apart from the
 * per-agent picks above.
 */
function DeclaredTools({
  keys,
  subagents,
  onRemove,
}: {
  keys: string[];
  subagents: AgentDraftSubAgent[];
  onRemove: (key: string) => void;
}) {
  return (
    <section aria-label="Tools in the definition" className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 px-1">
        <p className={EYEBROW}>In the definition</p>
        <p className="text-xs tabular-nums text-muted-foreground">{keys.length}</p>
      </div>
      <ul className="flex flex-col gap-1.5">
        {keys.map((key) => {
          const below = countUsesBelow(subagents, key);
          return (
            <li
              key={key}
              className="flex items-center gap-2.5 rounded-xl border border-border/60 bg-background/60 px-3 py-2"
            >
              <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Wrench className="h-3.5 w-3.5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <code className="block break-all font-mono text-[13px] font-medium text-foreground">
                  {key.slice(key.indexOf("/") + 1)}
                </code>
                <span className="block truncate text-xs text-muted-foreground">
                  {key.slice(0, Math.max(0, key.indexOf("/"))) || "MCP"}
                </span>
              </span>
              <button
                type="button"
                className={cn(ICON_BUTTON, "hover:text-destructive")}
                aria-label={`Remove ${key}${below ? ` (also from ${below} sub-agent${below === 1 ? "" : "s"})` : ""}`}
                title={below ? `Also removed from ${below} sub-agent${below === 1 ? "" : "s"}` : "Remove"}
                onClick={() => onRemove(key)}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** How many sub-agents, at any depth, list this tool themselves. */
const countUsesBelow = (nodes: AgentDraftSubAgent[], key: string): number =>
  nodes.reduce(
    (sum, node) => sum + (node.tools.includes(key) ? 1 : 0) + countUsesBelow(node.subagents ?? [], key),
    0,
  );

/** The built-ins, folded: every agent has them, so there is nothing to switch. */
function BuiltinsCard({ builtins }: { builtins: BuiltinToolInfo[] }) {
  const reduceMotion = useReducedMotion();
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-2xl border border-border/60 bg-background/50">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 rounded-2xl px-3.5 py-3 text-left focus-ring"
      >
        <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-[10px] bg-muted text-muted-foreground">
          <Command className="h-4 w-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-foreground">
            {builtins.length ? `${builtins.length} tools every agent has` : "Tools every agent has"}
          </span>
          <span className="block text-xs leading-snug text-muted-foreground">
            Files, planning, memory, sub-agents · ask first in Approvals
          </span>
        </span>
        <ChevronDown
          className={cn("h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
          aria-hidden
        />
      </button>
      <AnimatePresence initial={false}>
        {open && builtins.length ? (
          <motion.ul
            initial={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
            animate={reduceMotion ? { opacity: 1 } : { height: "auto", opacity: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden px-4"
          >
            {builtins.map((tool) => (
              <li key={tool.name} className="flex items-start gap-2.5 border-t border-border/40 py-2">
                <code className="mt-px flex-shrink-0 rounded bg-muted/60 px-1.5 py-px font-mono text-[11px] text-foreground">
                  {tool.name}
                </code>
                <span className="min-w-0 flex-1 text-xs leading-snug text-muted-foreground">
                  {tool.description || tool.group}
                  {tool.mainOnly ? " · main agent only" : ""}
                </span>
              </li>
            ))}
            <li className="h-2" aria-hidden />
          </motion.ul>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
