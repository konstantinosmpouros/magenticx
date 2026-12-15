import { ExternalLink, GitCommitHorizontal, Scale } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { shortVersion } from "@/features/plugins/lib/skillPage";

/**
 * SkillProvenance — where a remote skill comes from: its source, the exact
 * version (commit, or the publisher's sha256 digest), and its licence, with a
 * link to read it upstream at that version.
 *
 * One component for both places a remote skill appears — a catalogue search
 * result (what an Add would pin) and a pool card (what the user holds) — so
 * the two can never describe the same skill differently. Custom component
 * because shadcn has no "metadata line" primitive; it is a row of text badges.
 *
 * Every piece is text first: colour is never the only signal.
 */
type SkillProvenanceProps = {
  sourceLabel: string;
  commit: string | null;
  licence: string | null;
  upstreamUrl: string | null;
  className?: string;
};

export default function SkillProvenance({
  sourceLabel,
  commit,
  licence,
  upstreamUrl,
  className,
}: SkillProvenanceProps) {
  const { t } = useTranslation("plugins");
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground",
        className,
      )}
    >
      <span className="truncate font-medium text-foreground/80">{sourceLabel}</span>
      {commit ? (
        <span className="inline-flex items-center gap-1 font-mono tabular-nums" title={commit}>
          <GitCommitHorizontal className="h-3 w-3 shrink-0" aria-hidden />
          <span className="sr-only">{t("provenance.version")} </span>
          {shortVersion(commit)}
        </span>
      ) : null}
      {/* No licence means the publisher distributes the skill itself from its
          own domain; the source label already says who that is. */}
      {licence ? (
        <span className="inline-flex items-center gap-1">
          <Scale className="h-3 w-3 shrink-0" aria-hidden />
          <span className="sr-only">{t("provenance.licence")} </span>
          {licence}
        </span>
      ) : null}
      {upstreamUrl ? (
        <a
          href={upstreamUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-sm underline-offset-2 transition-colors hover:text-foreground hover:underline focus-ring"
        >
          {t("provenance.viewSource")}
          <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
          <span className="sr-only">{t("key.opensNewTab")}</span>
        </a>
      ) : null}
    </div>
  );
}
