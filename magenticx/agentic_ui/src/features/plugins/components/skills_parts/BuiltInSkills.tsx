import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useReducedMotion } from "framer-motion";
import { FileStack, RotateCw } from "lucide-react";

import { Button } from "@/shared/ui/button";
import type { PlatformSkillsState } from "@/shared/hooks/usePlatformSkills";
import { ExpandPanel } from "../plugins_parts/ExpandPanel";
import { PluginsChip } from "../plugins_parts/PluginsChip";
import { RowChevron } from "../plugins_parts/RowChevron";
import { UnfoldText } from "../plugins_parts/UnfoldText";
import SkillFilesViewer from "./SkillFilesViewer";
import SkillProvenance from "./SkillProvenance";
import { PRODUCT_NAME } from "@/shared/lib/consts/languages";

/**
 * The built-in skills (plan 44), folded at the foot of your skills list: the
 * skills that ship with mAgenticX and are on for every deep agent.
 *
 * One list item that folds — "Built-in skills · N · always on" — closed by
 * default, so your own skills stay the page. The fold and each row open
 * through ExpandPanel, like every other row on the page (Radix's Collapsible
 * unmounts its content, so it could only pop open); the rows appear with the
 * fold rather than replaying a stagger each time. Read-only by
 * design: no Remove and no switch, an "Always on" chip says why. A row opens
 * in place to show where the skill comes from and its file tree. When the
 * server ships none the fold is left out; a failed read keeps it, with a retry.
 */
export default function BuiltInSkills({ platform }: { platform: PlatformSkillsState }) {
  const { t } = useTranslation(["plugins", "common"]);
  const reduceMotion = useReducedMotion();
  const foldId = useId();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  if (!platform.error && !platform.loading && platform.skills.length === 0) return null;

  const toggle = (name: string) => {
    const willOpen = !expanded[name];
    if (willOpen) platform.loadDetail(name);
    setExpanded((prev) => ({ ...prev, [name]: willOpen }));
  };

  const label =
    platform.skills.length > 0
      ? t("builtIn.summary", { count: platform.skills.length })
      : t("installed.builtIn");

  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={foldId}
        className="flex w-full items-center gap-2 px-5 py-3.5 text-left text-[13px] text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground focus-ring focus-visible:ring-inset [@media(pointer:coarse)]:min-h-11"
      >
        <RowChevron open={open} className="h-[15px] w-[15px]" />
        {label}
      </button>
      <ExpandPanel open={open} id={foldId}>
        {platform.error ? (
          <div className="flex flex-wrap items-center gap-3 px-5 pb-4 pl-11 text-sm text-muted-foreground">
            {t("builtIn.loadFailed")}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={platform.retry}
              className="h-8 gap-1.5 rounded-full px-3 text-xs"
            >
              <RotateCw aria-hidden />
              {t("common:actions.retry")}
            </Button>
          </div>
        ) : platform.loading && platform.skills.length === 0 ? (
          <div className="space-y-2 px-5 pb-4 pl-11" aria-hidden>
            <div className="h-3.5 w-32 animate-pulse rounded bg-muted" />
            <div className="h-3 w-2/3 animate-pulse rounded bg-muted/70" />
          </div>
        ) : (
          <ul
            aria-label={t("installed.builtIn")}
            className="divide-y divide-border/50 border-t border-border/50"
          >
            {platform.skills.map((skill) => {
              const isOpen = Boolean(expanded[skill.name]);
              const detail = platform.details[skill.name];
              const detailError = platform.detailErrors[skill.name];
              return (
                <li key={skill.name}>
                  <button
                    type="button"
                    onClick={() => toggle(skill.name)}
                    aria-expanded={isOpen}
                    className="flex w-full items-start gap-3 py-3 pl-11 pr-5 text-left transition-colors duration-150 ease-out hover:bg-[hsl(var(--hover-surface))] focus-ring focus-visible:ring-inset"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-foreground">
                        {skill.name}
                      </span>
                      {skill.description ? (
                        <UnfoldText open={isOpen} className="mt-0.5">
                          {skill.description}
                        </UnfoldText>
                      ) : null}
                    </span>
                    {/* Level with the name line, however far the description unfolds. */}
                    <PluginsChip>{t("builtIn.alwaysOn")}</PluginsChip>
                    <RowChevron open={isOpen} className="mt-0.5" />
                  </button>
                  <ExpandPanel open={isOpen} className="space-y-3 pb-4 pl-11 pr-5">
                    {/* Outside the toggle: the provenance carries a link,
                          and a link inside a button is unreachable by Tab. */}
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <SkillProvenance
                        sourceLabel={skill.sourceLabel || PRODUCT_NAME}
                        commit={skill.sourceCommit}
                        licence={skill.licence}
                        upstreamUrl={skill.upstreamUrl}
                      />
                      {skill.fileCount > 0 ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                          <FileStack className="h-3 w-3 shrink-0" aria-hidden />
                          {t("builtIn.files", { count: skill.fileCount })}
                        </span>
                      ) : null}
                    </div>
                    {detail ? (
                      <SkillFilesViewer
                        files={detail.files}
                        fallbackContent={detail.content}
                        prefersReducedMotion={reduceMotion}
                      />
                    ) : detailError ? (
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span>{t("builtIn.filesFailed")}</span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => platform.loadDetail(skill.name)}
                          className="h-7 gap-1 px-2 text-xs"
                        >
                          <RotateCw aria-hidden />
                          {t("common:actions.retry")}
                        </Button>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">{t("builtIn.loadingFiles")}</p>
                    )}
                  </ExpandPanel>
                </li>
              );
            })}
          </ul>
        )}
      </ExpandPanel>
    </li>
  );
}
