import { useMemo, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import {
  Bot,
  Check,
  Copy,
  Download,
  ListFilter,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import type { Agent } from "@/shared/lib/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { SoftPanel } from "@/shared/ui/surfaces";
import { ToolbarButton } from "@/shared/ui/toolbar-button";
import {
  GALLERY_SCOPE_KEYS,
  GALLERY_SCOPES,
  cardFacts,
  filterAgentCards,
  type AgentCard,
  type GalleryScope,
} from "@/features/agents/lib/gallery";
import { KindBadge } from "@/features/agents/components/page";
import { AgentModelChip } from "./AgentModelChip";
import { useModelOptions } from "@/features/agents/hooks/useModelOptions";
import { PRIMARY_BUTTON } from "@/features/agents/lib/styles";

/**
 * The gallery's body: scope and search, then every agent as a card, platform
 * and custom together.
 *
 * Moved from the Settings → Agents list, where agents were one-line rows in a
 * 45rem panel. On a page they have room to be cards: the description gets two
 * lines and a custom agent shows what it is made of (model, tools, skills,
 * sub-agents), enough to tell two of your own apart without opening either.
 * Which agents are custom comes from the catalog's `kind`.
 */
export function AgentsIndex({
  cards,
  canAuthor,
  busyAgentId,
  onOpen,
  onCreate,
  onEdit,
  onDuplicate,
  onExport,
  onDelete,
}: {
  cards: AgentCard[];
  canAuthor: boolean;
  busyAgentId?: string | null;
  onOpen: (agent: Agent) => void;
  onCreate: () => void;
  onEdit: (agent: Agent) => void;
  onDuplicate: (agent: Agent) => void;
  onExport: (agent: Agent) => void;
  onDelete: (agent: Agent) => void;
}) {
  const { t } = useTranslation(["agents", "common"]);
  const reduceMotion = useReducedMotion();
  const models = useModelOptions();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<GalleryScope>("all");

  const visible = useMemo(() => filterAgentCards(cards, scope, query), [cards, scope, query]);
  const counts: Record<GalleryScope, number> = useMemo(
    () => ({
      all: cards.length,
      mine: cards.filter((c) => c.custom).length,
      platform: cards.filter((c) => !c.custom).length,
    }),
    [cards],
  );

  // "Mine" with nothing in it is a first visit, not a failed filter: it gets
  // the invitation to build one rather than "no matches".
  const firstAgent = scope === "mine" && counts.mine === 0 && !query.trim();

  return (
    <section className="space-y-5" aria-label={t("gallery.title")}>
      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search
            size={14}
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("gallery.searchPlaceholder")}
            aria-label={t("gallery.searchLabel")}
            className="h-9 w-full rounded-xl border border-border/60 bg-background/60 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus-ring"
          />
        </div>
        {/* The same filter icon and menu as the agent's Tools and Approvals tabs. */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <ToolbarButton
              label={
                scope === "all"
                  ? t("gallery.filter.label")
                  : t("gallery.filter.active", { scope: t(GALLERY_SCOPE_KEYS[scope]) })
              }
              marked={scope !== "all"}
            >
              <ListFilter className="h-[17px] w-[17px]" aria-hidden />
            </ToolbarButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48 rounded-xl p-1" onCloseAutoFocus={(event) => event.preventDefault()}>
            <DropdownMenuLabel className="px-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              {t("gallery.filter.show")}
            </DropdownMenuLabel>
            {GALLERY_SCOPES.map((s) => {
              const on = scope === s;
              return (
                <DropdownMenuItem
                  key={s}
                  role="menuitemradio"
                  aria-checked={on}
                  onSelect={() => setScope(s)}
                  className={cn("gap-2.5 rounded-lg px-2.5 py-2 text-[13px]", on && "font-medium text-foreground")}
                >
                  <span className="flex-1">{t(GALLERY_SCOPE_KEYS[s])}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{counts[s]}</span>
                  <Check className={cn("text-primary", on ? "opacity-100" : "opacity-0")} aria-hidden />
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {visible.length === 0 ? (
        <SoftPanel className="px-6 py-10 text-center">
          <span className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <Bot size={18} aria-hidden />
          </span>
          <p className="text-sm font-semibold text-foreground">
            {firstAgent ? t("gallery.empty.firstTitle") : t("gallery.empty.noMatchTitle")}
          </p>
          <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
            {firstAgent ? t("gallery.empty.firstBody") : t("gallery.empty.noMatchBody")}
          </p>
          {/* The empty state carries its own action rather than pointing at a
              button somewhere else on the page. */}
          {firstAgent && canAuthor ? (
            <button type="button" data-tour="agents-new" onClick={onCreate} className={cn(PRIMARY_BUTTON, "mt-5")}>
              <Plus className="h-4 w-4" aria-hidden /> {t("gallery.newAgent")}
            </button>
          ) : null}
        </SoftPanel>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((card, index) => {
            const { agent } = card;
            const Icon = agent.icon ?? Bot;
            const facts = cardFacts(card.summary, models);
            const busy = busyAgentId === agent.id;
            return (
              <motion.li
                key={agent.id}
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                // Capped, so a long list does not keep the last cards waiting.
                transition={{ duration: 0.22, ease: "easeOut", delay: Math.min(index, 8) * 0.035 }}
                className="group/card relative"
              >
                <button
                  type="button"
                  onClick={() => onOpen(agent)}
                  aria-label={
                    card.custom
                      ? t("gallery.card.customLabel", { name: agent.name })
                      : t("gallery.card.platformLabel", { name: agent.name })
                  }
                  aria-describedby={agent.description ? `agent-card-desc-${agent.id}` : undefined}
                  className={cn(
                    // A card of its own on the page: a surface, a hairline
                    // edge and a soft shadow; hover lifts it a little.
                    "group flex h-full w-full flex-col gap-3 rounded-[1.4rem] border border-border/70 bg-card p-5 text-left",
                    "shadow-[0_1px_2px_hsl(var(--foreground)/0.05),0_8px_24px_-16px_hsl(var(--foreground)/0.25)]",
                    "transition-[border-color,box-shadow,transform] duration-200 ease-out",
                    // The lift follows the whole card (menu included), not just this button.
                    "group-hover/card:-translate-y-0.5 group-hover/card:border-primary/35 group-hover/card:shadow-[0_1px_2px_hsl(var(--foreground)/0.05),0_16px_32px_-18px_hsl(var(--primary)/0.4)]",
                    "active:translate-y-0 motion-reduce:transform-none",
                    "focus-ring",
                    busy && "opacity-60",
                  )}
                >
                  <div className="flex items-start gap-3">
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/[0.08] text-primary ring-1 ring-primary/10 transition-colors group-hover:bg-primary/[0.12]">
                      <Icon size={20} aria-hidden />
                    </span>
                    {/* Room on the right for the menu button, which sits over
                        the card rather than inside the button. */}
                    <div className={cn("min-w-0 flex-1 pt-0.5", card.custom && "pr-7")}>
                      <p className="truncate text-sm font-semibold text-foreground">{agent.name}</p>
                      <span className="flex flex-wrap items-center gap-x-1.5">
                        <KindBadge custom={card.custom} className="mt-1 inline-block" />
                        <AgentModelChip agentId={agent.id} platform={!card.custom} />
                      </span>
                    </div>
                  </div>
                  {agent.description ? (
                    <p
                      id={`agent-card-desc-${agent.id}`}
                      className="line-clamp-2 text-xs leading-relaxed text-muted-foreground"
                    >
                      {agent.description}
                    </p>
                  ) : null}
                  {facts.length ? (
                    <ul
                      aria-label={t("gallery.card.madeOf")}
                      className="mt-auto flex flex-wrap gap-1.5 border-t border-border/50 pt-3 text-[11px] tabular-nums text-muted-foreground"
                    >
                      {facts.map((fact) => (
                        <li key={fact} className="rounded-md bg-muted/60 px-1.5 py-0.5">
                          {fact}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </button>

                {card.custom ? (
                  // Not modal: Delete opens a confirm dialog and the card (with this
                  // menu) then unmounts. A modal menu's page lock (pointer-events:
                  // none on <body>) was left behind, and nothing could be clicked.
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={t("gallery.card.actions", { name: agent.name })}
                        className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-[color,background-color,transform] duration-200 ease-out group-hover/card:-translate-y-0.5 motion-reduce:transform-none hover:bg-muted hover:text-foreground focus-ring data-[state=open]:bg-muted data-[state=open]:text-foreground [@media(pointer:coarse)]:size-11"
                      >
                        <MoreHorizontal size={16} aria-hidden />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => onEdit(agent)}>
                        <Pencil aria-hidden /> {t("common:actions.edit")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onDuplicate(agent)}>
                        <Copy aria-hidden /> {t("gallery.card.duplicate")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onExport(agent)}>
                        <Download aria-hidden /> {t("gallery.card.export")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => onDelete(agent)}>
                        <Trash2 aria-hidden /> {t("common:actions.delete")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </motion.li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
