import type * as React from "react";
import { ArrowLeft, FileDiff, History, Loader2, MoreHorizontal, Play, Rocket, Settings2, Trash2, Workflow as WorkflowIcon } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { SidebarTrigger } from "@/shared/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { HEADER_HIT } from "@/features/workflows/lib/builder/consts";
import { useTranslation } from "react-i18next";

/** The header's small pill buttons (28px high; 44px touch targets by hit areas). */
const PILL =
  "inline-flex h-7 flex-shrink-0 items-center gap-1 rounded-full text-[12px] font-medium transition-[background-color,transform,opacity] active:scale-[0.97] focus-ring disabled:cursor-not-allowed disabled:opacity-60";

/**
 * The builder's header (plan 50 §3.2): back · the workflow's tile and name
 * (edited in place, sized to its text) · save status (the draft saves
 * itself, R5) · issues pill · **Changes** (only with unpublished changes
 * to a live version: what the draft changed since — the user's edits and the
 * Workflow builder's alike — at the top of the History panel) · **Test run** · **Publish vN+1** (disabled
 * with issues or nothing new; its tooltip says why) · ⋯ (Settings, Version
 * history, Delete). Test run (plan 50 R7) saves the pending edit and runs the
 * draft as a test — published or not (D2) — then opens the run.
 */
export function BuilderHeader({
  backLabel,
  onBack,
  name,
  onName,
  nameMissing,
  compact,
  saveStatus,
  issues,
  saved,
  testing,
  publishLabel,
  publishEnabled,
  publishTip,
  publishing,
  onPublish,
  onTestRun,
  onSettings,
  settingsOpen,
  onHistory,
  changes = null,
  onDelete,
}: {
  backLabel: string;
  onBack: () => void;
  name: string;
  onName: (name: string) => void;
  nameMissing: boolean;
  compact: boolean;
  saveStatus: React.ReactNode;
  issues: React.ReactNode;
  /** The workflow exists on the server: Version history and Delete apply. */
  saved: boolean;
  /** A test run is starting (the draft saved first). */
  testing: boolean;
  publishLabel: string;
  publishEnabled: boolean;
  publishTip: string;
  publishing: boolean;
  onPublish: () => void;
  onTestRun: () => void;
  onSettings: () => void;
  settingsOpen: boolean;
  onHistory: () => void;
  /** Unpublished changes to a live version: the "Changes" pill opens them; null hides it. */
  changes?: { liveVersionNo: number | null; onOpen: () => void } | null;
  onDelete: () => void;
}) {
  const { t } = useTranslation("workflows");
  return (
    <header className="relative z-30 flex flex-shrink-0 items-center gap-2 border-b border-border/50 bg-background/80 px-3 py-2.5 backdrop-blur sm:gap-3 sm:px-4">
      <SidebarTrigger
        aria-label={t("header.toggleSidebar")}
        className="inline-flex h-9 w-9 flex-shrink-0 rounded-xl bg-transparent text-foreground hover:bg-[hsl(var(--hover-surface))] md:hidden [&_svg]:size-5"
      />
      <button
        type="button"
        onClick={onBack}
        className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:coarse)]:min-h-11"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
        <span className="sr-only max-w-[10rem] truncate sm:not-sr-only">{backLabel}</span>
      </button>
      <span className="hidden h-5 w-px flex-shrink-0 bg-border/70 sm:block" aria-hidden />
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span className="hidden h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-primary/[0.12] text-primary sm:flex">
          <WorkflowIcon className="h-4 w-4" aria-hidden />
        </span>
        <input
          value={name}
          onChange={(event) => onName(event.target.value)}
          placeholder={t("settings.namePlaceholder")}
          aria-label={t("builderHeader.name")}
          aria-invalid={nameMissing || undefined}
          maxLength={120}
          size={Math.max(12, name.length + 1)}
          className={cn(
            "min-w-0 truncate rounded-lg border border-transparent bg-transparent px-1.5 py-1 text-[15px] font-semibold tracking-tight text-foreground transition-colors placeholder:font-medium placeholder:text-muted-foreground/70 hover:border-border/60 focus-visible:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 sm:max-w-[20rem]",
            // Every workflow has a title: after a save attempt without one, the field says so.
            nameMissing && "border-destructive/50 bg-destructive/[0.04] placeholder:text-destructive/70",
          )}
        />
        {saveStatus}
        {issues}
      </div>
      {changes ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={changes.onOpen}
              data-testid="workflow-header-changes"
              className={cn(
                HEADER_HIT,
                PILL,
                "border border-border/70 text-foreground hover:bg-[hsl(var(--hover-surface))]",
                compact ? "w-7 justify-center px-0" : "px-2.5",
              )}
              aria-label={t("header.changesTip", { n: changes.liveVersionNo ?? 1 })}
            >
              <FileDiff className="h-3 w-3" aria-hidden />
              {compact ? null : <span aria-hidden>{t("header.changes")}</span>}
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="text-xs">
            {t("header.changesTip", { n: changes.liveVersionNo ?? 1 })}
          </TooltipContent>
        </Tooltip>
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={onTestRun}
            disabled={testing}
            className={cn(
              HEADER_HIT,
              PILL,
              "border border-border/70 text-foreground hover:bg-[hsl(var(--hover-surface))]",
              compact ? "w-7 justify-center px-0" : "px-2.5",
            )}
            aria-label={t("canvasMenu.testRun")}
          >
            {testing ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <Play className="h-3 w-3" aria-hidden />}
            {compact ? null : <span aria-hidden>{t("canvasMenu.testRun")}</span>}
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="text-xs">
          {t("builderHeader.testTip")}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={publishEnabled ? -1 : 0} className="flex-shrink-0 rounded-full focus-ring">
            <button
              type="button"
              data-tour="workflow-save"
              onClick={onPublish}
              disabled={!publishEnabled}
              aria-label={publishEnabled ? publishLabel : `${publishLabel}: ${publishTip}`}
              className={cn(
                HEADER_HIT,
                PILL,
                "bg-primary font-semibold text-primary-foreground hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50",
                compact ? "w-7 justify-center px-0" : "px-2.5",
              )}
            >
              {publishing ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <Rocket className="h-3 w-3" aria-hidden />}
              {compact ? null : <span aria-hidden>{publishLabel}</span>}
            </button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="text-xs">
          {publishTip}
        </TooltipContent>
      </Tooltip>
      {/* Not modal: Delete opens a confirm dialog; a modal menu's body lock could be left behind. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(
              HEADER_HIT,
              "flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring data-[state=open]:bg-[hsl(var(--hover-surface))]",
              settingsOpen && "text-primary",
            )}
            aria-label={t("header.moreActions")}
          >
            <MoreHorizontal className="h-3.5 w-3.5" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="wf-dense-menu w-48 p-1">
          <DropdownMenuItem onSelect={onSettings}>
            <Settings2 aria-hidden />
            {t("output.settings")}
          </DropdownMenuItem>
          {saved ? (
            <>
              <DropdownMenuItem onSelect={onHistory}>
                <History aria-hidden />
                {t("header.versionHistory")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onDelete} className="text-destructive focus:text-destructive">
                <Trash2 aria-hidden />
                {t("header.deleteWorkflow")}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
