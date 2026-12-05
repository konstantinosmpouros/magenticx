import { KeySquare, PowerOff, SlidersHorizontal } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import type { ProviderBlockCopy } from "@/shared/lib/types";
import { ProviderLogo } from "@/shared/ui/provider-logo";

/**
 * "OpenAI is off. Turn it on or pick another model" (plan 47 §3.4): what a
 * composer or Try it shows instead of a generic send error when a provider
 * the agent's models need is not usable, with the two ways out — Settings →
 * Providers, and the agent's model choice. Built here because it is a
 * notice row with two links, not a shadcn Alert (which has no action slot);
 * shared because the chat composer and the builder's Try it both show it.
 */
export function ProviderBlockBanner({
  block,
  onOpenProviders,
  onChooseModel,
  chooseModelLabel = "Choose another model",
  className,
}: {
  /** What is wrong and what to do; its provider's mark, when it names one, leads the banner. */
  block: ProviderBlockCopy;
  onOpenProviders: () => void;
  /** The agent's model choice; omitted where there is none to go to. */
  onChooseModel?: () => void;
  chooseModelLabel?: string;
  className?: string;
}) {
  return (
    <div
      role="alert"
      data-testid="provider-block-banner"
      className={cn(
        "flex flex-col gap-2.5 rounded-2xl border border-destructive/35 bg-destructive/[0.07] px-3.5 py-3 sm:flex-row sm:items-center sm:gap-3",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {block.provider ? (
          <span className="relative mt-0.5 shrink-0">
            <ProviderLogo providerId={block.provider} size="sm" className="h-7 w-7 rounded-lg [&_svg]:h-4 [&_svg]:w-4" />
            <span className="absolute -bottom-1 -right-1 grid h-3.5 w-3.5 place-items-center rounded-full bg-destructive text-destructive-foreground ring-2 ring-background">
              <PowerOff className="h-2 w-2" aria-hidden />
            </span>
          </span>
        ) : (
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
            <PowerOff className="h-3.5 w-3.5" aria-hidden />
          </span>
        )}
        <div className="min-w-0">
          <p className="text-[13px] font-semibold leading-snug text-foreground">{block.title}</p>
          <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{block.description}</p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-[2.375rem] sm:pl-0">
        <button
          type="button"
          onClick={onOpenProviders}
          className="relative inline-flex items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-ring after:absolute after:-inset-y-1.5 after:inset-x-0 after:content-['']"
        >
          <KeySquare className="h-3.5 w-3.5" aria-hidden />
          Providers
        </button>
        {onChooseModel ? (
          <button
            type="button"
            onClick={onChooseModel}
            className="relative inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring after:absolute after:-inset-y-1.5 after:inset-x-0 after:content-['']"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
            {chooseModelLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}
