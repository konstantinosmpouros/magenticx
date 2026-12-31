"use client";

import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { Badge } from "@/shared/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/shared/ui/collapsible";
import { cn } from "@/shared/lib/utils";
import { ChevronDownIcon, DotIcon } from "lucide-react";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { createContext, memo, useCallback, useContext, useMemo, useRef } from "react";

type ChainOfThoughtContextValue = {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
};

const ChainOfThoughtContext = createContext<ChainOfThoughtContextValue | null>(null);

const useChainOfThought = () => {
  const context = useContext(ChainOfThoughtContext);
  if (!context) {
    throw new Error("ChainOfThought components must be used within ChainOfThought");
  }
  return context;
};

export type ChainOfThoughtProps = ComponentProps<"div"> & {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export const ChainOfThought = memo(
  ({
    className,
    open,
    defaultOpen = false,
    onOpenChange,
    children,
    ...props
  }: ChainOfThoughtProps) => {
    const [isOpen, setIsOpen] = useControllableState({
      prop: open,
      defaultProp: defaultOpen,
      onChange: onOpenChange,
    });

    const chainOfThoughtContext = useMemo(() => ({ isOpen, setIsOpen }), [isOpen, setIsOpen]);

    return (
      <ChainOfThoughtContext.Provider value={chainOfThoughtContext}>
        <div className={cn("not-prose max-w-prose space-y-4", className)} {...props}>
          {children}
        </div>
      </ChainOfThoughtContext.Provider>
    );
  },
);

export type ChainOfThoughtHeaderProps = ComponentProps<typeof CollapsibleTrigger>;

export const ChainOfThoughtHeader = memo(
  ({ className, children, ...props }: ChainOfThoughtHeaderProps) => {
    const { isOpen, setIsOpen } = useChainOfThought();
    const { t } = useTranslation("common");

    return (
      <Collapsible onOpenChange={setIsOpen} open={isOpen}>
        <CollapsibleTrigger
          className={cn(
            "flex w-full items-center gap-2 text-muted-foreground text-sm transition-colors hover:text-foreground",
            className,
          )}
          {...props}
        >
          <span className="flex flex-1 items-center gap-1 text-left">
            {children ?? t("chainOfThought.title")}
            <ChevronDownIcon
              className={cn(
                "size-4 shrink-0 transition-transform duration-300 ease-out",
                isOpen ? "rotate-180" : "rotate-0",
              )}
            />
          </span>
        </CollapsibleTrigger>
      </Collapsible>
    );
  },
);

export type ChainOfThoughtStepProps = Omit<ComponentProps<"div">, "children"> & {
  /** Null: a step without an icon of its own, listed inside another one. */
  icon?: ComponentType<{ className?: string }> | null;
  label?: ReactNode;
  description?: string;
  status?: "complete" | "active" | "pending";
  hideConnector?: boolean;
  /** A thin line under the icon, down the side of what the step opened to. */
  rail?: boolean;
  children?: ReactNode;
};

export const ChainOfThoughtStep = memo(
  ({
    className,
    icon: Icon = DotIcon,
    label,
    description,
    status = "complete",
    hideConnector = false,
    rail = false,
    children,
    ...props
  }: ChainOfThoughtStepProps) => {
    const statusStyles = {
      complete: "text-muted-foreground",
      active: "text-foreground",
      pending: "text-muted-foreground/50",
    };

    return (
      <div
        className={cn(
          "flex gap-2 text-sm",
          statusStyles[status],
          "fade-in-0 slide-in-from-top-2 animate-in",
          className,
        )}
        {...props}
      >
        {Icon ? (
          <div className="relative mt-0.5">
            <Icon className="size-4" />
            {!hideConnector && (
              // Starts just below the icon and overshoots the row's bottom edge to
              // bridge the inter-step gap — collapsed single-line rows otherwise
              // leave the connector zero-height and invisible.
              <div className="-mx-px absolute top-5 -bottom-5 left-1/2 w-px bg-border" />
            )}
            {rail && <div className="-mx-px absolute top-6 bottom-0 left-1/2 w-px bg-border" />}
          </div>
        ) : null}
        <div className="min-w-0 flex-1 space-y-2">
          {label != null && label !== "" && <div>{label}</div>}
          {description && <div className="text-muted-foreground text-xs">{description}</div>}
          {children}
        </div>
      </div>
    );
  },
);

export type ChainOfThoughtSearchResultsProps = ComponentProps<"div">;

export const ChainOfThoughtSearchResults = memo(
  ({ className, ...props }: ChainOfThoughtSearchResultsProps) => (
    <div className={cn("flex items-center gap-2", className)} {...props} />
  ),
);

export type ChainOfThoughtSearchResultProps = ComponentProps<typeof Badge>;

export const ChainOfThoughtSearchResult = memo(
  ({ className, children, ...props }: ChainOfThoughtSearchResultProps) => (
    <Badge
      className={cn("gap-1 px-2 py-0.5 font-normal text-xs", className)}
      variant="secondary"
      {...props}
    >
      {children}
    </Badge>
  ),
);

export type ChainOfThoughtContentProps = ComponentProps<typeof CollapsibleContent>;

/** The steps, growing out of the header and folding back into it (the
    collapsible content animates its height, so nothing below jumps). */
export const ChainOfThoughtContent = memo(
  ({ className, children, ...props }: ChainOfThoughtContentProps) => {
    const { isOpen } = useChainOfThought();

    return (
      <Collapsible open={isOpen}>
        <CollapsibleContent
          className={cn("mt-2 space-y-3 text-popover-foreground outline-none", className)}
          {...props}
        >
          {children}
        </CollapsibleContent>
      </Collapsible>
    );
  },
);

/**
 * The collapsed block's live peek: the newest step, greyed, under the header,
 * so a running block says what it is doing without being opened. When the
 * next step arrives the old one lifts up and blurs out while the new one rises
 * in from below (mode "popLayout": the box's height follows the new step).
 * Hidden while the block is open, and when `stepKey` is null (the block is
 * done). Never cut by a fixed height: a long thought is clamped to three lines.
 */
/**
 * Holds the peek at the tallest its steps have been while it shows. A step
 * replacing a taller one (a three-line thought by a one-line tool) would
 * otherwise shorten the block at once and move the whole answer under it up,
 * then down again with the next tall step — the chat jumping while it streams.
 * Grows with its steps, never shrinks until the peek goes.
 */
function useHeightRatchet() {
  const observer = useRef<ResizeObserver | null>(null);
  return useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el || typeof ResizeObserver === "undefined") return;
    let tallest = 0;
    const hold = () => {
      // The step in flow; a leaving one is absolutely positioned (popLayout).
      let natural = 0;
      for (const child of Array.from(el.children)) {
        if (getComputedStyle(child).position !== "absolute") natural = Math.max(natural, (child as HTMLElement).offsetHeight);
      }
      if (natural > tallest) {
        tallest = natural;
        el.style.minHeight = `${tallest}px`;
      }
    };
    observer.current = new ResizeObserver(hold);
    observer.current.observe(el);
    for (const child of Array.from(el.children)) observer.current.observe(child);
    hold();
  }, []);
}

export const ChainOfThoughtPeek = memo(
  ({ stepKey, children }: { stepKey: string | null; children?: ReactNode }) => {
    const { isOpen } = useChainOfThought();
    const reduce = useReducedMotion();
    const show = !isOpen && stepKey !== null;
    const ratchet = useHeightRatchet();
    return (
      <AnimatePresence initial={false}>
        {show ? (
          <motion.div
            key="cot-peek"
            layout
            initial={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
            animate={reduce ? { opacity: 1 } : { height: "auto", opacity: 1 }}
            exit={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={{ duration: 0.28, ease: EASE_ENTER }}
            className="relative overflow-hidden"
            aria-live="polite"
          >
            <div ref={ratchet} className="relative">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div
                key={stepKey}
                layout="position"
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 14, filter: "blur(3px)" }}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, y: -16, scale: 0.97, filter: "blur(3px)" }}
                transition={{ duration: 0.34, ease: EASE_ENTER }}
                // A preview, so not clickable — except a part marked
                // `data-peek-interactive` (a running command's panel, whose
                // output the reader scrolls and opens or closes while it runs).
                className="pointer-events-none pb-1 pt-1 opacity-70 saturate-50 [&_.animate-in]:animate-none [&_p]:my-0 [&_p]:line-clamp-3 [&_[data-peek-interactive]]:pointer-events-auto"
              >
                {children}
              </motion.div>
            </AnimatePresence>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    );
  },
);

export type ChainOfThoughtImageProps = ComponentProps<"div"> & {
  caption?: string;
};

export const ChainOfThoughtImage = memo(
  ({ className, children, caption, ...props }: ChainOfThoughtImageProps) => (
    <div className={cn("mt-2 space-y-2", className)} {...props}>
      <div className="relative flex max-h-[22rem] items-center justify-center overflow-hidden rounded-lg bg-muted p-3">
        {children}
      </div>
      {caption && <p className="text-muted-foreground text-xs">{caption}</p>}
    </div>
  ),
);

ChainOfThought.displayName = "ChainOfThought";
ChainOfThoughtHeader.displayName = "ChainOfThoughtHeader";
ChainOfThoughtStep.displayName = "ChainOfThoughtStep";
ChainOfThoughtSearchResults.displayName = "ChainOfThoughtSearchResults";
ChainOfThoughtSearchResult.displayName = "ChainOfThoughtSearchResult";
ChainOfThoughtContent.displayName = "ChainOfThoughtContent";
ChainOfThoughtImage.displayName = "ChainOfThoughtImage";
