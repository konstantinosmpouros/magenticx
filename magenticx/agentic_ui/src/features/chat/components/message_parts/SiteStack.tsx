/**
 * The sites an answer stands on, as small round icons one over the other, then
 * how many sources there are besides: "+10". The look the phone app's answer
 * footer has on its Sources button.
 *
 * The icons are the app's own (`SiteIcon`: our origin only, a site without one
 * shows its first letter). Said in words beside it, so it is for the eye alone.
 * Written here because the avatar groups of the component libraries carry
 * people's pictures with fallbacks of their own.
 */
import { formatNumber } from "@/shared/lib/i18n/format";
import { SiteIcon } from "@/shared/ui/site-icon";

const MAX_SHOWN = 4;

export function SiteStack({ sites, total }: { sites: readonly string[]; /** All the sources. */ total: number }) {
  const shown = sites.slice(0, MAX_SHOWN);
  const more = total - shown.length;
  if (!shown.length) return null;
  return (
    <span aria-hidden className="flex shrink-0 items-center" data-testid="site-stack">
      {shown.map((site) => (
        <span key={site} className="-ml-2 grid h-6 w-6 place-items-center rounded-full bg-card p-0.5 first:ml-0">
          <SiteIcon site={site} size={20} className="rounded-full" />
        </span>
      ))}
      {more > 0 ? <span className="pl-1.5 text-[13px] tabular-nums leading-[18px] text-muted-foreground">+{formatNumber(more)}</span> : null}
    </span>
  );
}
