/**
 * The list inside a Sources panel (plan 42): first the sources the text
 * points at, with no heading; then a "More" section, always titled, with the
 * other pages found — the first few shown and a long tail behind "N more".
 * Each row is the site's logo and host over the title (two lines at most) and
 * the page's snippet; the title's link stretches over the whole row, so the
 * row is one target and one link (new tab, no referrer).
 *
 * One list for both places that show sources: an answer's Sources panel
 * (`AnswerSourcesPanel`) and Deep research's Sources tab (`ResearchDetails`).
 * Research adds only `meta` — a few words after the host on each row (the
 * report's citation number, the trust tier) — and its own `footer`; without
 * them the rows are exactly the answer panel's.
 */
import { useTranslation } from "react-i18next";
import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import type { AnswerSources } from "@/features/chat/lib/answerSources";
import { citationHostname, plainSnippet } from "@/shared/lib/citations";
import { isHttpUrl } from "@/shared/lib/schemas";
import type { CitationSource } from "@/shared/lib/types";
import { SiteIcon } from "@/shared/ui/site-icon";

/** How many of the "More" sources show before the "N more" button. */
const MORE_VISIBLE = 8;

/** Extra metadata for a row, after its host (research: "· [1] · Primary"); null for none. */
export type SourceRowMeta = (source: CitationSource) => ReactNode;

export function SourcesList({
  sources,
  meta,
  footer,
}: {
  sources: AnswerSources;
  meta?: SourceRowMeta;
  /** Under the list (research: what the user's lists blocked). */
  footer?: ReactNode;
}) {
  const { t } = useTranslation("chat");
  const [expanded, setExpanded] = useState(false);
  // Two lists can be on screen at once (an answer's panel, a research's details).
  const moreHeadingId = useId();
  const { cited, more } = sources;
  const shownMore = expanded ? more : more.slice(0, MORE_VISIBLE);
  const hidden = more.length - shownMore.length;

  if (!cited.length && !more.length) {
    const none = <p className="px-2 text-sm text-muted-foreground">{t("sources.none")}</p>;
    return footer ? (
      <div className="space-y-6">
        {none}
        {footer}
      </div>
    ) : (
      none
    );
  }
  return (
    <div className="space-y-6">
      {cited.length ? <SourceRows sources={cited} label={t("sources.cited")} meta={meta} /> : null}
      {more.length ? (
        // Its own section, always titled: the other pages the answer's runs read.
        <section aria-labelledby={moreHeadingId} className="space-y-1.5">
          <h3 id={moreHeadingId} className="px-2 text-sm font-semibold text-foreground">
            {t("sources.more")}
          </h3>
          <SourceRows sources={shownMore} label={t("sources.moreSources")} meta={meta} />
          {hidden > 0 ? (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="ml-1 inline-flex h-9 items-center gap-1 rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground focus-ring [@media(hover:none)]:h-11"
            >
              {t("sources.hiddenMore", { count: hidden })}
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
        </section>
      ) : null}
      {footer}
    </div>
  );
}

function SourceRows({ sources, label, meta }: { sources: CitationSource[]; label: string; meta?: SourceRowMeta }) {
  return (
    <ul aria-label={label} className="space-y-0.5">
      {sources.map((source) => (
        <SourceRow key={source.id} source={source} meta={meta} />
      ))}
    </ul>
  );
}

function SourceRow({ source, meta }: { source: CitationSource; meta?: SourceRowMeta }) {
  if (!isHttpUrl(source.url)) return null;
  const host = citationHostname(source.url);
  const extra = meta?.(source) ?? null;
  return (
    // The title's link stretches over the whole row (after:inset-0): one
    // large target, one link for a screen reader.
    <li
      className="relative rounded-lg px-2 py-2.5 transition-colors duration-150 hover:bg-muted/60 has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring"
      data-testid="source-row"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <SiteIcon site={source.url} size={14} />
        <span className="truncate">{host}</span>
        {extra}
      </div>
      <a
        href={source.url}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="mt-1 line-clamp-2 text-sm font-semibold leading-snug text-foreground outline-none after:absolute after:inset-0 after:rounded-lg after:content-['']"
      >
        {source.title || host}
      </a>
      {source.snippet ? (
        <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
          {plainSnippet(source.snippet)}
        </p>
      ) : null}
    </li>
  );
}
