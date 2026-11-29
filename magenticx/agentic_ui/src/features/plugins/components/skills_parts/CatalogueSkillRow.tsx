import { useId } from "react";
import { motion, useReducedMotion, type MotionProps } from "framer-motion";
import { Check, FileStack, Loader2, Plus, RotateCw } from "lucide-react";

import { Button } from "@/shared/ui/button";
import type { CatalogueSkill, CatalogueSkillDetail } from "@/shared/lib/types";
import { ExpandPanel } from "../plugins_parts/ExpandPanel";
import { PluginsChip } from "../plugins_parts/PluginsChip";
import { RowChevron } from "../plugins_parts/RowChevron";
import { UnfoldText } from "../plugins_parts/UnfoldText";
import SkillFilesViewer from "./SkillFilesViewer";
import SkillProvenance from "./SkillProvenance";

const fileCountLabel = (n: number) => `${n} file${n === 1 ? "" : "s"}`;

/**
 * One result on the skill catalogue page, openable in place so you can read a
 * skill before you add it — the same row as one of your skills (SkillRow):
 * the name and its chip, one line of what it does, and the action level with
 * the name.
 *
 * Closed, the description is one line. Open, it unfolds to the whole text and
 * below it come where the skill comes from (source, the version an Add would
 * pin, licence, View source) and its files, read on the first open. Opening
 * adds nothing; Add stays on the row, beside the toggle (a button inside a
 * button is invalid HTML), and a skill already in your list says so instead.
 */
export default function CatalogueSkillRow({
  skill,
  expanded,
  detail,
  loadingDetail,
  detailError,
  inList,
  adding,
  onToggle,
  onRetry,
  onAdd,
  motionProps,
}: {
  skill: CatalogueSkill;
  expanded: boolean;
  detail: CatalogueSkillDetail | undefined;
  loadingDetail: boolean;
  detailError: string | undefined;
  /** The skill is already in your list: no Add. */
  inList: boolean;
  adding: boolean;
  onToggle: () => void;
  onRetry: () => void;
  /** Absent: the server cannot add skills right now (the button is disabled). */
  onAdd?: () => void;
  motionProps: MotionProps;
}) {
  const reduceMotion = useReducedMotion();
  const panelId = useId();

  return (
    <motion.li
      {...motionProps}
      // The only surface that paints the row's hover.
      className="group/row transition-colors duration-150 ease-out hover:bg-[hsl(var(--hover-surface))] focus-within:bg-[hsl(var(--hover-surface))]"
    >
      {/* Top-aligned, not centred: when the description unfolds, Add stays
          level with the skill's name instead of drifting to the middle. */}
      <div className="flex items-start gap-2 py-1 pl-2 pr-3 sm:pr-4">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={panelId}
          className="flex min-w-0 flex-1 items-start gap-3 rounded-xl px-3 py-2 text-left focus-ring [@media(pointer:coarse)]:min-h-11"
        >
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-semibold text-foreground">{skill.name}</span>
              {skill.category ? <PluginsChip>{skill.category}</PluginsChip> : null}
            </span>
            {skill.description ? (
              <UnfoldText open={expanded} className="mt-0.5">
                {skill.description}
              </UnfoldText>
            ) : null}
          </span>
          {/* Level with the name line, however far the description unfolds. */}
          <RowChevron open={expanded} className="mt-0.5" />
        </button>

        {inList ? (
          <span className="mt-0.5 inline-flex h-8 shrink-0 items-center gap-1 px-2 text-xs text-muted-foreground">
            <Check className="h-3.5 w-3.5" aria-hidden />
            In your skills
          </span>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onAdd}
            disabled={!onAdd || adding}
            aria-label={`Add ${skill.name} from ${skill.sourceLabel}`}
            className="mt-0.5 h-8 shrink-0 gap-1 rounded-full px-3 text-xs font-semibold [@media(pointer:coarse)]:mt-0 [@media(pointer:coarse)]:h-11"
          >
            {adding ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />}
            {adding ? "Adding…" : "Add"}
          </Button>
        )}
      </div>

      <ExpandPanel open={expanded} id={panelId} className="space-y-3 px-5 pb-4">
        {/* Outside the toggle: the provenance carries a link, and a link
            inside a button is unreachable by Tab. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <SkillProvenance
            sourceLabel={skill.sourceLabel}
            commit={skill.commit}
            licence={skill.licence}
            upstreamUrl={skill.upstreamUrl}
          />
          {detail && detail.files.length > 0 ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              <FileStack className="h-3 w-3 shrink-0" aria-hidden />
              {fileCountLabel(detail.files.length)}
            </span>
          ) : null}
        </div>
        {detail ? (
          <SkillFilesViewer
            files={detail.files}
            fallbackContent={detail.content}
            prefersReducedMotion={reduceMotion}
          />
        ) : detailError && !loadingDetail ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" role="alert">
            <span>Couldn't load the files. {detailError}</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={onRetry}
              className="h-7 gap-1 px-2 text-xs"
            >
              <RotateCw aria-hidden />
              Retry
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Loading files…</p>
        )}
      </ExpandPanel>
    </motion.li>
  );
}
