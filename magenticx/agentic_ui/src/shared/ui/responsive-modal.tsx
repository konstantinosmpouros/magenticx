import type { ElementType, ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/shared/ui/sheet";
import { cn } from "@/shared/lib/utils";

/**
 * A form's modal surface: a centred Dialog on a wide screen, a bottom Sheet on
 * a phone (plan 46 §4.4.1; the MCP tab's first, then Settings' custom model
 * servers, plan 47 §3.12). Both are the shared shadcn primitives —
 * one Radix dialog either way: focus trap, Escape, the overlay closes it, and
 * the content unmounts when it closes, so a half-typed key goes with it.
 *
 * It only arranges the chrome both shapes share: an optional Back, the title
 * and one line under it, then the body, which brings its own scroll area and
 * footer.
 */
export function ResponsiveModal({
  open,
  onOpenChange,
  compact,
  title,
  description,
  onBack,
  wide = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Phone layout: a bottom sheet. */
  compact: boolean;
  title: string;
  description: string;
  /** A step back inside the modal (step 2 → step 1). */
  onBack?: () => void;
  /** A wider dialog, for a file to read (mcp.json); the phone sheet is full width anyway. */
  wide?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation("common");
  const header = (Title: ElementType, Description: ElementType) => (
    <div className={cn("flex items-start gap-2", compact ? "px-4 pb-2 pt-2" : "px-5 pb-3 pt-5 pr-12")}>
      {onBack ? (
        <button
          type="button"
          onClick={onBack}
          aria-label={t("actions.back")}
          className="relative -ml-1.5 mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring after:absolute after:-inset-1.5 after:content-['']"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
        </button>
      ) : null}
      <div className="min-w-0 flex-1">
        <Title className="text-[17px] font-semibold leading-tight tracking-tight text-foreground">{title}</Title>
        <Description className="mt-1 text-[13px] leading-snug text-muted-foreground">{description}</Description>
      </div>
    </div>
  );

  if (compact) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          hideClose
          // The dialog's layer (z-[92]): above the app's panels, Settings among them.
          overlayClassName="z-[92]"
          className="z-[92] flex max-h-[92dvh] flex-col gap-0 rounded-t-[1.4rem] border-border/70 bg-card p-0"
        >
          <div aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-border" />
          {header(SheetTitle, SheetDescription)}
          {children}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "flex max-h-[min(44rem,90dvh)] flex-col gap-0 overflow-hidden border-border/70 bg-card p-0",
          wide ? "max-w-[44rem]" : "max-w-[34rem]",
        )}
      >
        {header(DialogTitle, DialogDescription)}
        {children}
      </DialogContent>
    </Dialog>
  );
}
