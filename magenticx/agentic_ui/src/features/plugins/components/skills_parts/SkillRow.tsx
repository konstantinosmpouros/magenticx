import { useId, useState } from "react";
import { motion, useReducedMotion, type MotionProps } from "framer-motion";
import { ExternalLink, FileText, MoreHorizontal, Trash2 } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { cn } from "@/shared/lib/utils";
import type { UserSkill, UserSkillDetail } from "@/shared/lib/types";
import { ExpandPanel } from "../plugins_parts/ExpandPanel";
import { PluginsChip } from "../plugins_parts/PluginsChip";
import { UnfoldText } from "../plugins_parts/UnfoldText";
import SkillFilesViewer from "./SkillFilesViewer";
import SkillProvenance from "./SkillProvenance";

/**
 * One of your skills on the Plugins → Skills list: its name, where it came
 * from (Custom in the accent, Catalogue neutral) and one line of what it does,
 * with a ⋯ menu for the rest (its files, its upstream source, Remove).
 *
 * Closed, the description is one line (the text written for agents runs
 * long). Open, that same line unfolds to the whole text, and below it come the
 * provenance of a catalogue skill (source, pinned version, licence) and its
 * files. Remove is asked for here and confirmed by the list.
 */
export default function SkillRow({
  skill,
  expanded,
  detail,
  loadingDetail,
  onToggle,
  onRemove,
  motionProps,
}: {
  skill: UserSkill;
  expanded: boolean;
  detail: UserSkillDetail | undefined;
  loadingDetail: boolean;
  onToggle: () => void;
  /** Ask to remove the skill (the list confirms first). Absent: no Remove. */
  onRemove?: () => void;
  motionProps: MotionProps;
}) {
  const reduceMotion = useReducedMotion();
  const panelId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const touchMenuTrigger = useTouchMenuTrigger();
  const custom = skill.type === "custom";
  const upstreamUrl = skill.provenance?.upstreamUrl ?? null;

  return (
    <motion.li
      {...motionProps}
      // The only surface that paints the row's hover.
      className="group/row transition-colors duration-150 ease-out hover:bg-[hsl(var(--hover-surface))] focus-within:bg-[hsl(var(--hover-surface))]"
    >
      {/* Top-aligned, not centred: when the description unfolds the ⋯ stays
          level with the skill's name instead of drifting to the middle. */}
      <div className="flex items-start gap-2 py-1 pl-2 pr-3 sm:pr-4">
        {/* The toggle and the menu are siblings: a button inside a button is
            invalid HTML and confuses screen readers. */}
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={panelId}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-left focus-ring [@media(pointer:coarse)]:min-h-11"
        >
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-semibold text-foreground">{skill.name}</span>
              <PluginsChip tone={custom ? "accent" : "neutral"}>
                {custom ? "Custom" : "Catalogue"}
              </PluginsChip>
            </span>
            {skill.description ? (
              <UnfoldText open={expanded} className="mt-0.5">
                {skill.description}
              </UnfoldText>
            ) : null}
          </span>
        </button>

        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild {...touchMenuTrigger(() => setMenuOpen((open) => !open))}>
            <button
              type="button"
              aria-label={`More for ${skill.name}`}
              className={cn(
                "grid h-9 w-9 flex-shrink-0 place-items-center rounded-[10px] text-muted-foreground transition-[background-color,color,opacity,transform] duration-150 ease-out focus-ring active:scale-[0.94] [@media(pointer:coarse)]:size-11",
                "hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground data-[state=open]:bg-[hsl(var(--hover-surface-strong))] data-[state=open]:text-foreground",
                // Quiet until the row is in play, on a mouse only: a finger
                // has no hover to reveal it.
                "[@media(hover:hover)]:opacity-60 [@media(hover:hover)]:group-hover/row:opacity-100 [@media(hover:hover)]:group-focus-within/row:opacity-100 data-[state=open]:opacity-100",
              )}
            >
              <MoreHorizontal size={18} aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[12.5rem]">
            <DropdownMenuItem
              className="min-h-9 gap-2.5 [@media(pointer:coarse)]:min-h-11"
              onSelect={onToggle}
            >
              <FileText aria-hidden />
              {expanded ? "Hide files" : "View files"}
            </DropdownMenuItem>
            {upstreamUrl ? (
              <DropdownMenuItem
                asChild
                className="min-h-9 gap-2.5 [@media(pointer:coarse)]:min-h-11"
              >
                <a href={upstreamUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink aria-hidden />
                  View source
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </DropdownMenuItem>
            ) : null}
            {onRemove ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  className="min-h-9 gap-2.5 [@media(pointer:coarse)]:min-h-11"
                  onSelect={onRemove}
                >
                  <Trash2 aria-hidden />
                  Remove
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <ExpandPanel open={expanded} id={panelId} className="space-y-3 px-5 pb-4">
        {skill.provenance ? (
          <SkillProvenance
            sourceLabel={skill.provenance.sourceLabel}
            commit={skill.provenance.commit}
            licence={skill.provenance.licence}
            upstreamUrl={skill.provenance.upstreamUrl}
          />
        ) : null}
        {detail ? (
          <SkillFilesViewer
            files={detail.files ?? []}
            fallbackContent={detail.content}
            prefersReducedMotion={reduceMotion}
          />
        ) : loadingDetail ? (
          <p className="text-xs text-muted-foreground">Loading files…</p>
        ) : (
          <p className="text-xs text-muted-foreground">Couldn't load the files.</p>
        )}
      </ExpandPanel>
    </motion.li>
  );
}
