import { Cable, PowerOff, SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import type { ProviderBlockCopy } from "@/shared/lib/types";
import { ProviderLogo } from "@/shared/ui/provider-logo";

/** How many provider marks the fan shows before the rest become "+N". */
const MAX_FANNED = 4;

/**
 * Each fanned card's tilt and nudge, front card first: a hand of playing cards
 * held in a loose fan. Static transforms (no motion), so reduced motion needs
 * no guard.
 */
const FAN_TILT_DEG = [-6, 4, 12, 20] as const;
const FAN_STEP_PX = 9;

/**
 * The marks of the providers a blocked agent needs, fanned like a hand of
 * playing cards: the first on top, each next one a little further right and
 * turned a little more. A plate of the page's background behind each mark
 * draws the ring that separates the overlapping cards. More than four end in
 * a "+N" count. Decorative: the banner's title names every provider.
 */
function ProviderFan({ providers }: { providers: readonly string[] }) {
  const shown = providers.slice(0, MAX_FANNED);
  const extra = providers.length - shown.length;
  const single = shown.length === 1;
  return (
    <span
      aria-hidden
      data-testid="provider-fan"
      className="relative flex h-6 shrink-0 items-center"
      // The fan is as wide as its last card's offset plus one card.
      style={{ width: `${24 + (shown.length - 1) * FAN_STEP_PX}px` }}
    >
      {shown.map((providerId, index) => (
        <span
          key={providerId}
          data-fan-card={providerId}
          className="absolute left-0 top-0 rounded-[7px] bg-background p-px shadow-sm"
          style={{
            zIndex: shown.length - index,
            transform: single
              ? undefined
              : `translateX(${index * FAN_STEP_PX}px) rotate(${FAN_TILT_DEG[index]}deg)`,
            transformOrigin: "50% 90%",
          }}
        >
          <ProviderLogo providerId={providerId} size="sm" className="h-[22px] w-[22px] rounded-md [&_svg]:h-3.5 [&_svg]:w-3.5" />
        </span>
      ))}
      {/* The "off" mark on the front card, where it never covers another mark. */}
      <span
        className="absolute -bottom-1 left-[15px] z-10 grid h-3 w-3 place-items-center rounded-full bg-destructive text-destructive-foreground ring-2 ring-background"
      >
        <PowerOff className="h-[7px] w-[7px]" aria-hidden />
      </span>
      {extra > 0 ? (
        <span
          data-testid="provider-fan-more"
          className="absolute top-1/2 -translate-y-1/2 rounded-full bg-muted px-1 text-[10px] font-semibold leading-4 text-muted-foreground ring-2 ring-background"
          style={{ left: `${24 + (shown.length - 1) * FAN_STEP_PX - 4}px`, zIndex: shown.length + 1 }}
        >
          +{extra}
        </span>
      ) : null}
    </span>
  );
}

/**
 * "OpenAI is off. Turn it on or pick another model" (plan 47 §3.4): what a
 * composer or Try it shows instead of a generic send error when a provider
 * the agent's models need is not usable, with the two ways out — Settings →
 * Providers, and the agent's model choice. Built here because it is a
 * notice row with two links, not a shadcn Alert (which has no action slot);
 * shared because the chat composer and the builder's Try it both show it.
 *
 * Compact on purpose: it sits over the composer, so it is one line at every
 * width — the title alone (cut with an ellipsis if it must be; the longer
 * hint is its tooltip), the two buttons on the right, their words dropped on
 * a phone so the line holds. The buttons' invisible `after:` areas keep the
 * 44px touch target.
 */
export function ProviderBlockBanner({
  block,
  onOpenProviders,
  onChooseModel,
  chooseModelLabel: chooseModelLabelProp,
  className,
}: {
  /** What is wrong and what to do; the marks of the providers it names lead the banner. */
  block: ProviderBlockCopy;
  onOpenProviders: () => void;
  /** The agent's model choice; omitted where there is none to go to. */
  onChooseModel?: () => void;
  chooseModelLabel?: string;
  className?: string;
}) {
  const { t } = useTranslation("common");
  const chooseModelLabel = chooseModelLabelProp ?? t("providerBlock.chooseModel");
  return (
    <div
      role="alert"
      data-testid="provider-block-banner"
      className={cn(
        "flex items-center gap-2 rounded-xl border border-destructive/35 bg-destructive/[0.07] px-3 py-1.5 sm:gap-3",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {block.providers.length ? (
          <ProviderFan providers={block.providers} />
        ) : (
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-destructive/10 text-destructive">
            <PowerOff className="h-3.5 w-3.5" aria-hidden />
          </span>
        )}
        <p className="min-w-0 truncate text-xs font-semibold text-foreground" title={block.description}>
          {block.title}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onOpenProviders}
          aria-label={t("providerBlock.providers")}
          className="relative inline-flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-full bg-primary px-2 sm:px-2.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-ring after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']"
        >
          <Cable className="h-3.5 w-3.5" aria-hidden />
          <span className="hidden sm:inline">{t("providerBlock.providers")}</span>
        </button>
        {onChooseModel ? (
          <button
            type="button"
            onClick={onChooseModel}
            aria-label={chooseModelLabel}
            className="relative inline-flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-full px-2 sm:px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">{chooseModelLabel}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
