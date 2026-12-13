import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";

import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { Skeleton } from "@/shared/ui/skeleton";
import { InfoCard } from "@/shared/ui/surfaces";
import { cn } from "@/shared/lib/utils";
import type { SkillFile } from "@/shared/lib/types";
import { skillBody } from "@/features/plugins/lib/skillPage";
import SkillFilesViewer from "./SkillFilesViewer";

/**
 * A skill's page, "What's inside" (plan 51): SKILL.md rendered as markdown
 * and folding (open at first, held to a short height), then the whole folder
 * in the file viewer. Skeleton lines until the folder is read.
 */
export function SkillInside({
  content,
  files,
  reduceMotion,
}: {
  content: string | null;
  files: SkillFile[] | null;
  reduceMotion: boolean;
}) {
  const [open, setOpen] = useState(true);
  const bodyId = useId();
  return (
    <InfoCard
      title="What's inside"
      description={files ? `${files.length} ${files.length === 1 ? "file" : "files"} in the skill's folder.` : undefined}
      className="[&>div:last-child]:mt-3"
    >
      {content === null || files === null ? (
        <div aria-busy="true" aria-label="Loading the skill's files" className="space-y-2.5 py-2">
          <Skeleton className="h-3.5 w-40" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      ) : (
        <div className="space-y-3">
          <div className="overflow-hidden rounded-[1.4rem] border border-border/70 bg-card">
            <button
              type="button"
              onClick={() => setOpen((value) => !value)}
              aria-expanded={open}
              aria-controls={bodyId}
              className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring"
            >
              <span className="font-mono text-[12.5px] font-semibold text-foreground">SKILL.md</span>
              <ChevronDown
                className={cn("h-4 w-4 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-180")}
                aria-hidden
              />
            </button>
            {open ? (
              <div id={bodyId} className="max-h-80 overflow-y-auto border-t border-border/50 px-5 py-4 text-[14px]">
                <MarkdownRenderer content={skillBody(content)} />
              </div>
            ) : null}
          </div>
          <SkillFilesViewer files={files} fallbackContent={content} prefersReducedMotion={reduceMotion} />
        </div>
      )}
    </InfoCard>
  );
}
