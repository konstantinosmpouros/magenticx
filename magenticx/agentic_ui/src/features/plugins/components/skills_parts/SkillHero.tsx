import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Download, Loader2, Lock, MoreHorizontal, Plus, ShieldCheck, Sparkles, Trash2, User } from "lucide-react";

import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { cn } from "@/shared/lib/utils";
import type { SkillPageModel } from "@/features/plugins/lib/skillPage";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";
import { PageChip } from "../server_parts/PageChip";
import { SkillTile } from "../plugins_parts/SkillTile";

const MENU_ITEM = "min-h-9 gap-2.5 [@media(pointer:coarse)]:min-h-11";

/**
 * The head of a skill's page (plan 51), in the connector page's frame: the
 * tile (its maker's logo), its name, where it comes from (its upstream, or "Custom"), what
 * it is (Skill, its folder, Verified or Only you), and the one thing to do —
 * Add before it is added; once added, a ⋯ menu (Download SKILL.md, Remove). One
 * that ships with the app says it is always on.
 */
export function SkillHero({
  model,
  adding,
  canDownload,
  onAdd,
  onDownload,
  onRemove,
}: {
  model: SkillPageModel;
  adding: boolean;
  /** SKILL.md has been read, so it can be saved. */
  canDownload: boolean;
  onAdd?: () => void;
  onDownload: () => void;
  onRemove?: () => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const [menuOpen, setMenuOpen] = useState(false);
  const touchMenuTrigger = useTouchMenuTrigger();
  return (
    <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
      <div className="flex min-w-0 flex-1 items-start gap-4">
        <SkillTile source={model.sourceId ?? model.sourceLabel} size="xl" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-2xl font-semibold tracking-tight text-foreground">{model.title}</h2>
          {model.custom ? (
            <p className="mt-0.5 text-[13px] text-muted-foreground">{t("skillHero.custom")}</p>
          ) : model.upstreamUrl ? (
            <a
              href={model.upstreamUrl}
              target="_blank"
              rel="noreferrer noopener"
              referrerPolicy="no-referrer"
              className="mt-0.5 inline-flex items-center gap-0.5 rounded text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-ring"
            >
              {model.sourceLabel ?? t("skillAside.source")}
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </a>
          ) : model.sourceLabel ? (
            <p className="mt-0.5 text-[13px] text-muted-foreground">{model.sourceLabel}</p>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-1.5">
            <PageChip icon={Sparkles}>{t("skillHero.skill")}</PageChip>
            {model.category ? <PageChip>{model.category}</PageChip> : null}
            {model.builtIn ? (
              <PageChip icon={Lock}>{t("builtIn.alwaysOn")}</PageChip>
            ) : model.custom ? (
              <PageChip icon={User}>{t("skillAside.onlyYou")}</PageChip>
            ) : (
              <PageChip icon={ShieldCheck} className="bg-success/10 text-success ring-0">
                {t("skillHero.verified")}
              </PageChip>
            )}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {!model.added && !model.builtIn && onAdd ? (
          <Button
            type="button"
            onClick={onAdd}
            disabled={adding}
            aria-busy={adding || undefined}
            className={cn(PILL_BUTTON, TOUCH_HIT, "px-5 max-sm:flex-1")}
          >
            {adding ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />}
            {adding ? t("hero.adding") : t("skillHero.add")}
          </Button>
        ) : null}
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild {...touchMenuTrigger(() => setMenuOpen((open) => !open))}>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t("hero.moreFor", { name: model.title })}
              className={cn("h-9 w-9 flex-none rounded-full", TOUCH_HIT)}
            >
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[13rem]">
            <DropdownMenuItem className={MENU_ITEM} disabled={!canDownload} onSelect={onDownload}>
              <Download aria-hidden />
              {t("skillHero.download")}
            </DropdownMenuItem>
            {model.added && onRemove ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem className={cn(MENU_ITEM, "text-destructive focus:text-destructive")} onSelect={onRemove}>
                  <Trash2 aria-hidden />
                  {t("common:actions.remove")}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
