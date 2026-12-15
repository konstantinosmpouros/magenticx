import { Skeleton } from "@/shared/ui/skeleton";
import { useTranslation } from "react-i18next";
import { InfoCard } from "@/shared/ui/surfaces";
import type { SkillFile } from "@/shared/lib/types";
import SkillFilesViewer from "./SkillFilesViewer";

/**
 * A skill's page, "What's inside" (plan 51): the folder in the one two-pane
 * file viewer, SKILL.md open first. Skeleton lines until the folder is read.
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
  const { t } = useTranslation("plugins");
  return (
    <InfoCard
      title={t("inside.title")}
      description={files ? t("inside.description", { count: files.length }) : undefined}
      className="[&>div:last-child]:mt-3"
    >
      {content === null || files === null ? (
        <div aria-busy="true" aria-label={t("inside.loading")} className="space-y-2.5 py-2">
          <Skeleton className="h-3.5 w-40" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      ) : (
        <SkillFilesViewer files={files} fallbackContent={content} prefersReducedMotion={reduceMotion} fill />
      )}
    </InfoCard>
  );
}
