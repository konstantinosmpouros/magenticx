import type { ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { RADIX_MOTION, SCRIM } from "@/shared/lib/motion/panels";
import { useIsMobile } from "@/shared/hooks/use-mobile";

/**
 * A panel that slides in over the right of the page — a bottom sheet on a
 * phone — without taking the page away: it is not modal, so no overlay blocks
 * the page. Escape, its close button or a click anywhere outside it puts it
 * away, and that click still reaches what it was aimed at (a canvas node, a
 * toolbar button). Focus leaving on its own (a file picker closing, a toast)
 * does not close it: only a pointer press does.
 */
export function SidePanel({
  open,
  onOpenChange,
  title,
  description,
  actions,
  children,
  footer,
  header,
  bodyClassName,
  footerClassName,
  wide = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  /** Buttons in the panel's header, left of its close button. */
  actions?: ReactNode;
  children: ReactNode;
  /** Pinned under the scrolling body (a composer), outside its scroll. */
  footer?: ReactNode;
  /**
   * A header of the panel's own (Try it's agent name and pill) in place of the
   * title block: one borderless row, the title and description kept for
   * screen readers only, then `actions` and the close button.
   */
  header?: ReactNode;
  /** Merged over the scrolling body's padding. */
  bodyClassName?: string;
  /** Merged over the footer's border and padding. */
  footerClassName?: string;
  wide?: boolean;
}) {
  const { t } = useTranslation("common");
  const mobile = useIsMobile();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange} modal={mobile}>
      <DialogPrimitive.Portal>
        {mobile ? (
          <DialogPrimitive.Overlay
            className={cn("fixed inset-0 z-50", SCRIM, RADIX_MOTION.backdrop)}
          />
        ) : null}
        <DialogPrimitive.Content
          onFocusOutside={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => {
            // A toast is not "the page": pressing it must not close the panel.
            const target = event.target as Element | null;
            if (target?.closest?.("[data-sonner-toaster]")) event.preventDefault();
          }}
          className={cn(
            "fixed z-50 flex flex-col bg-background text-foreground shadow-[0_24px_60px_-20px_hsl(var(--foreground)/0.35)] focus:outline-none",
            mobile
              ? cn("inset-x-0 bottom-0 max-h-[88svh] rounded-t-[1.4rem] border-t border-border/60", RADIX_MOTION.sheet.bottom)
              : cn(
                  "bottom-3 right-3 top-3 rounded-[1.4rem] border border-border/60",
                  wide ? "w-[min(620px,calc(100vw-1.5rem))]" : "w-[min(540px,calc(100vw-1.5rem))]",
                  RADIX_MOTION.sheet.right,
                ),
          )}
        >
          {mobile ? (
            <span className="mx-auto mt-2.5 h-1 w-10 flex-shrink-0 rounded-full bg-muted-foreground/25" aria-hidden />
          ) : null}
          {header ? (
            <div className="flex h-14 flex-shrink-0 items-center gap-2 px-4">
              <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
              <DialogPrimitive.Description className="sr-only">{description ?? title}</DialogPrimitive.Description>
              <div className="flex min-w-0 flex-1 items-center gap-2">{header}</div>
              {actions ? <div className="flex flex-shrink-0 items-center gap-1">{actions}</div> : null}
              <DialogPrimitive.Close
                className="relative flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-foreground transition-colors after:absolute after:-inset-1 hover:bg-[hsl(var(--hover-surface))] focus-ring"
                aria-label={t("actions.close")}
              >
                <X className="h-[18px] w-[18px]" aria-hidden />
              </DialogPrimitive.Close>
            </div>
          ) : (
            <div className="flex flex-shrink-0 items-start gap-3 border-b border-border/50 px-5 pb-3.5 pt-4">
              <div className="min-w-0 flex-1">
                <DialogPrimitive.Title className="text-[15px] font-semibold tracking-tight text-foreground">
                  {title}
                </DialogPrimitive.Title>
                {description ? (
                  <DialogPrimitive.Description className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                    {description}
                  </DialogPrimitive.Description>
                ) : (
                  <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
                )}
              </div>
              {actions ? <div className="flex flex-shrink-0 items-center gap-1.5">{actions}</div> : null}
              <DialogPrimitive.Close
                className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring"
                aria-label={t("actions.close")}
              >
                <X className="h-4 w-4" aria-hidden />
              </DialogPrimitive.Close>
            </div>
          )}
          <div className={cn("scrollbar-muted min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4", bodyClassName)}>
            {children}
          </div>
          {footer ? (
            <div className={cn("flex-shrink-0 border-t border-border/50 px-5 pb-4 pt-3", footerClassName)}>{footer}</div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
