import { ArrowLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";

/**
 * The Plugins page's header on an inner page (a server's page, the skill
 * builder): a back arrow, then "Plugins › <where from> › <this page>". Every
 * earlier crumb goes back; the last one is the page itself.
 */
export function PluginsBreadcrumb({
  from,
  current,
  onBack,
}: {
  /** The middle crumb ("Installed", "MCP servers"), hidden on a phone; none for a page one level down. */
  from: string | null;
  current: string;
  onBack: () => void;
}) {
  const { t } = useTranslation("plugins");
  const crumb =
    "rounded-lg text-muted-foreground transition-colors hover:text-foreground focus-ring";
  return (
    <nav aria-label={t("breadcrumb.label")} className="flex min-w-0 flex-1 items-center gap-1">
      <button
        type="button"
        onClick={onBack}
        aria-label={t("page.backToPlugins")}
        className="-ml-2 mr-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:coarse)]:size-11"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
      </button>
      <ol className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
        <li className="shrink-0">
          <button type="button" onClick={onBack} className={crumb}>
            {t("page.title")}
          </button>
        </li>
        {from ? (
          <>
            <li aria-hidden className="hidden shrink-0 text-muted-foreground/50 sm:block">
              <ChevronRight className="h-4 w-4" />
            </li>
            <li className="hidden shrink-0 sm:block">
              <button type="button" onClick={onBack} className={crumb}>
                {from}
              </button>
            </li>
          </>
        ) : null}
        <li aria-hidden className="shrink-0 text-muted-foreground/50">
          <ChevronRight className="h-4 w-4" />
        </li>
        <li className="min-w-0" aria-current="page">
          {/* The inner page's title: the page's h1 while the tabs' "Plugins" is away. */}
          <h1 className="truncate text-sm font-medium text-foreground">{current}</h1>
        </li>
      </ol>
    </nav>
  );
}
