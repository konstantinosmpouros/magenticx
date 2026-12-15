import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { useTranslation } from "react-i18next";

import { SidebarTrigger } from "@/shared/ui/sidebar";

/**
 * A section page's header: an optional link back up, the title and a one-line
 * subtitle, with the phone's sidebar toggle. The Agents pages and
 * `/workflows/new` share it.
 */
export function PageHeader({
  title,
  subtitle,
  icon,
  badge,
  back,
  actions,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  /** A leading tile, e.g. the agent's icon on its own page. */
  icon?: ReactNode;
  badge?: ReactNode;
  /** A link back up the section ("Agents", or the agent being edited). */
  back?: { label: string; onClick: () => void };
  actions?: ReactNode;
}) {
  const { t } = useTranslation("common");
  return (
    <header className="relative flex-shrink-0 px-4 pb-4 pt-4 sm:px-6 sm:pt-6">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3">
        {back ? (
          <button
            type="button"
            onClick={back.onClick}
            className="-ml-1.5 inline-flex w-fit items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring [@media(pointer:coarse)]:min-h-11"
          >
            <ArrowLeft size={13} aria-hidden />
            {back.label}
          </button>
        ) : null}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            {/* On mobile the sidebar is an overlay sheet and this page covers
                ChatHeader's own trigger — the same md:hidden toggle Automations
                carries, so there is always a way back to the sidebar. */}
            <SidebarTrigger
              aria-label={t("sidebar.toggle")}
              className="inline-flex h-10 w-10 flex-shrink-0 rounded-xl bg-transparent text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-visible:ring-2 focus-visible:ring-ring md:hidden [&_svg]:size-5"
            />
            {icon}
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="truncate text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
                  {title}
                </h1>
                {badge}
              </div>
              {subtitle ? (
                <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{subtitle}</p>
              ) : null}
            </div>
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      </div>
    </header>
  );
}
