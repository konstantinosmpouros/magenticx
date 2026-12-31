import { type ReactNode, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { cn } from "@/shared/lib/utils";

/**
 * One confirmation dialog for destructive actions.
 *
 * Every destructive surface in the app had rolled its own — most commonly an
 * inline "click delete twice" built from a local id in component state, which
 * is easy to trigger by accident and looks different everywhere it appears.
 *
 * Built on the existing `dialog` primitive rather than pulling in
 * `@radix-ui/react-alert-dialog`: the behaviour needed here (modal, focus trap,
 * escape to dismiss) is already there, and adding a dependency to restate it
 * would be cost without benefit.
 *
 * The action runs inside the dialog so the button can own its own pending
 * state — the caller does not have to thread `busy` through from above, and the
 * dialog stays open (and disabled) until the work settles.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel: confirmLabelProp,
  cancelLabel: cancelLabelProp,
  destructive = true,
  onConfirm,
  alternative,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  /** Resolves when the action is done; the dialog closes on success only. */
  onConfirm: () => Promise<void> | void;
  /** A second destructive answer that does more; quieter than the first, so it is not pressed by habit. */
  alternative?: { label: string; onConfirm: () => Promise<void> | void };
}) {
  const { t } = useTranslation("common");
  const confirmLabel = confirmLabelProp ?? t("actions.delete");
  const cancelLabel = cancelLabelProp ?? t("actions.cancel");
  const [running, setRunning] = useState<"confirm" | "alternative" | null>(null);
  const busy = running !== null;

  const run = async (which: "confirm" | "alternative", action: () => Promise<void> | void) => {
    if (busy) return;
    setRunning(which);
    try {
      await action();
      onOpenChange(false);
    } catch (error) {
      // The caller has surfaced the error; the dialog stays open so the user can
      // retry rather than losing context. Ends here: nothing awaits this click,
      // so a rethrow would only be an unhandled rejection.
      if (import.meta.env.DEV) console.error("ConfirmDialog action failed:", error);
    } finally {
      setRunning(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="flex items-start gap-3">
            {destructive ? (
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
                <AlertTriangle size={17} aria-hidden />
              </span>
            ) : null}
            <div className="min-w-0 space-y-1.5 text-left">
              <DialogTitle className="text-base">{title}</DialogTitle>
              <DialogDescription className="text-sm leading-relaxed">
                {description}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:flex-wrap sm:gap-2">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            disabled={busy}
            className="h-10 rounded-full border border-border/60 bg-background/60 px-4 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring disabled:opacity-60"
          >
            {cancelLabel}
          </button>
          {alternative ? (
            <button
              type="button"
              onClick={() => void run("alternative", alternative.onConfirm)}
              disabled={busy}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-destructive/40 px-4 text-sm font-semibold text-destructive transition-colors hover:bg-destructive/10 focus-ring disabled:cursor-not-allowed disabled:opacity-60"
            >
              {running === "alternative" ? <Loader2 size={14} className="animate-spin" aria-hidden /> : null}
              {alternative.label}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void run("confirm", onConfirm)}
            disabled={busy}
            className={cn(
              "inline-flex items-center justify-center gap-2 h-10 rounded-full px-4 text-sm font-semibold transition-all",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              "active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 disabled:active:scale-100",
              destructive
                ? "bg-destructive text-destructive-foreground hover:bg-destructive/90 focus-visible:ring-destructive/60"
                : "bg-primary text-primary-foreground hover:bg-primary/90 focus-visible:ring-primary/60",
            )}
          >
            {running === "confirm" ? <Loader2 size={14} className="animate-spin" aria-hidden /> : null}
            {confirmLabel}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
