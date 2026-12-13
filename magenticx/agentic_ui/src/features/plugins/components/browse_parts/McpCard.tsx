import { ArrowRight, Check, KeyRound, Loader2, LogIn, Plus, type LucideIcon } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { cn } from "@/shared/lib/utils";
import type { McpCatalogueEntry, PluginsNeed } from "@/shared/lib/types";
import { entryNeed, needText } from "@/features/plugins/lib/browse";
import { categoryLabel } from "@/features/plugins/lib/mcpServers";
import { CATEGORY_ICON } from "@/features/plugins/lib/categoryIcons";

const NEED_ICON: Record<PluginsNeed, LucideIcon> = { free: Check, key: KeyRound, sign_in: LogIn };

/**
 * One MCP server in Browse (plan 51): its logo, name and fine category, what
 * it does, and what adding it asks for. The whole card opens the server's
 * page (one stretched link); Add sits above that link — at once for a free
 * server, through the key dialog or the vendor's sign-in otherwise.
 */
export function McpCard({
  entry,
  busy,
  onOpen,
  onAdd,
}: {
  entry: McpCatalogueEntry;
  /** Its add or sign-in is running. */
  busy: boolean;
  onOpen: () => void;
  onAdd: () => void;
}) {
  const need = entryNeed(entry);
  const NeedIcon = NEED_ICON[need];
  const CategoryIcon = CATEGORY_ICON[entry.category];
  return (
    <article
      aria-label={entry.name}
      className="group/card relative flex h-full flex-col rounded-2xl border border-border/70 bg-card p-4 transition-[border-color,box-shadow] duration-200 focus-within:border-primary/30 hover:border-primary/30 hover:shadow-[0_8px_24px_-12px_hsl(var(--primary)/0.35)]"
    >
      <div className="flex items-center gap-3">
        <McpServerTile host={entry.logoHost} name={entry.name} size="lg" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-foreground">
            <button
              type="button"
              onClick={onOpen}
              className="text-left outline-none after:absolute after:inset-0 after:rounded-2xl after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-ring"
            >
              {entry.name}
            </button>
          </h3>
          <p className="flex items-center gap-1 truncate text-xs text-muted-foreground">
            <CategoryIcon className="h-3 w-3 shrink-0" aria-hidden />
            {categoryLabel(entry.category)}
          </p>
        </div>
        <ArrowRight
          className="h-4 w-4 shrink-0 -translate-x-1 text-muted-foreground opacity-0 transition-[opacity,transform] duration-200 group-hover/card:translate-x-0 group-hover/card:opacity-100 motion-reduce:transition-none"
          aria-hidden
        />
      </div>
      <p className="mb-3 mt-3 line-clamp-2 text-[13px] leading-relaxed text-muted-foreground">{entry.description}</p>
      <div className="mt-auto flex min-h-11 items-center justify-between gap-2 border-t border-border/50 pt-3">
        <span className={cn("flex min-w-0 items-center gap-1.5 text-xs", need === "free" ? "text-success" : "text-muted-foreground")}>
          <NeedIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="truncate">{needText(entry)}</span>
        </span>
        {entry.added ? (
          <span className="flex shrink-0 items-center gap-1 px-1 text-xs font-medium text-muted-foreground">
            <Check className="h-3.5 w-3.5" aria-hidden />
            {entry.addedByUrl ? "Added by URL" : "Added"}
          </span>
        ) : (
          <Button
            type="button"
            size="sm"
            onClick={onAdd}
            disabled={busy}
            aria-busy={busy || undefined}
            aria-label={`Add ${entry.name}`}
            className="relative z-10 h-8 shrink-0 gap-1 rounded-full px-3.5 after:absolute after:-inset-1.5 after:content-['']"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Plus className="h-3.5 w-3.5" aria-hidden />}
            {busy ? (need === "sign_in" ? "Signing in" : "Adding") : need === "sign_in" ? "Connect" : "Add"}
          </Button>
        )}
      </div>
    </article>
  );
}
