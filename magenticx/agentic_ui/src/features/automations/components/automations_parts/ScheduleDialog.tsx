/**
 * The New / Edit schedule panel: a centred dialog on desktop (shared/ui
 * dialog), a near-full-height bottom sheet on phones (the panel pattern's
 * `BottomSheet`, under 768px via useIsMobile: drag the handle down, or flick,
 * to close — plan 50 R1). Both share one body — a fixed header (title and
 * close), the optional "From template" line, then the form, whose steps
 * scroll above its sticky footer. Radix owns the focus trap and Esc.
 *
 * The dialog animates with Framer Motion (forceMount under AnimatePresence,
 * so the exit plays): a fade with a 0.98 → 1 scale in 220ms, out in 150ms;
 * reduced motion fades only. It is centred with `inset-0 m-auto h-fit`
 * rather than translate(-50%), so the scale owns the transform.
 */
import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Agent, ScheduleFormInitial, ScheduledTaskCreatePayload } from "@/shared/lib/types";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { EASE_ENTER, EASE_EXIT } from "@/shared/lib/motion/panels";
import { cn } from "@/shared/lib/utils";
import { Dialog, DialogClose, DialogOverlay, DialogPortal, DialogTitle } from "@/shared/ui/dialog";
import { BottomSheet } from "@/shared/ui/panel";
import ScheduleForm from "@/features/automations/components/automations_parts/ScheduleForm";
import { ICON_BUTTON } from "@/features/automations/lib/styles";

type ScheduleDialogProps = {
  open: boolean;
  mode: "create" | "edit";
  /** Changes whenever a new form should start (another schedule, a template). */
  formKey: string;
  agents: Agent[];
  initial?: ScheduleFormInitial;
  /**
   * The template the form was filled from, if any: a dismissible "From
   * template: …" line above the steps. The panel is the template's preview,
   * so there is no separate detail view.
   */
  templateLabel?: string | null;
  submitting: boolean;
  submitError?: string | null;
  onSubmit: (payload: ScheduledTaskCreatePayload) => void;
  onClose: () => void;
};

/**
 * Land on the instruction rather than the close button — on a pointer
 * device; on touch, focusing would throw up the keyboard over the panel
 * before the user has read it.
 */
function focusInstruction(event: Event) {
  event.preventDefault();
  const panel = event.currentTarget as HTMLElement | null;
  if (!window.matchMedia?.("(hover: hover)").matches) {
    panel?.focus({ preventScroll: true });
    return;
  }
  panel?.querySelector<HTMLElement>("#task-prompt")?.focus({ preventScroll: true });
}

/** The header, the template line and the form: the same in the dialog and the sheet. */
function SchedulePanelBody({
  mode,
  formKey,
  agents,
  initial,
  templateLabel,
  submitting,
  submitError,
  onSubmit,
  onClose,
  inSheet = false,
}: Omit<ScheduleDialogProps, "open"> & {
  /** In the phone sheet, which names the dialog itself: the title is a plain heading. */
  inSheet?: boolean;
}) {
  const { t } = useTranslation(["automations", "common"]);
  const editing = mode === "edit";
  const Title = inSheet ? "h2" : DialogTitle;
  // The template line is dismissed per form: a new form (another template) shows it again.
  const [dismissedFor, setDismissedFor] = React.useState<string | null>(null);
  const showTemplate = Boolean(templateLabel) && dismissedFor !== formKey;
  return (
    <>
      <div className="flex flex-shrink-0 items-center gap-2 border-b border-border py-3 pl-4 pr-2.5 sm:py-3.5 sm:pl-6 sm:pr-4">
        <Title className="min-w-0 flex-1 text-base font-semibold leading-tight">
          {t(editing ? "dialog.editSchedule" : "dialog.newSchedule")}
        </Title>
        <DialogClose aria-label={t("common:actions.close")} disabled={submitting} className={ICON_BUTTON}>
          <X className="h-[17px] w-[17px]" aria-hidden />
        </DialogClose>
      </div>
      {showTemplate ? (
        <div
          className="flex flex-shrink-0 items-center gap-2 border-b border-border bg-muted/60 py-1.5 pl-4 pr-2.5 text-xs text-foreground sm:pl-6 sm:pr-4"
          role="status"
        >
          <span className="min-w-0 flex-1 truncate">
            <span className="text-muted-foreground">{t("templates.fromTemplate")} </span>
            <span className="font-medium">{templateLabel}</span>
          </span>
          <button
            type="button"
            aria-label={t("templates.dismiss")}
            onClick={() => setDismissedFor(formKey)}
            className={cn(ICON_BUTTON, "h-8 w-8")}
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      ) : null}
      <ScheduleForm
        key={formKey}
        agents={agents}
        initial={initial}
        submitLabel={editing ? t("common:actions.save") : t("dialog.createSchedule")}
        submitting={submitting}
        submitError={submitError}
        onSubmit={onSubmit}
        onCancel={onClose}
      />
    </>
  );
}

export function ScheduleDialog({ open, ...body }: ScheduleDialogProps) {
  const { t } = useTranslation(["automations", "common"]);
  const phone = useIsMobile();
  const reduceMotion = useReducedMotion() ?? false;
  const onOpenChange = (next: boolean) => {
    if (!next && !body.submitting) body.onClose();
  };

  if (phone) {
    // Covers the page's box (the route view), not the whole app; a submit in
    // flight keeps it open, as the dialog does.
    return (
      <BottomSheet
        open={open}
        onClose={() => onOpenChange(false)}
        label={t(body.mode === "edit" ? "dialog.editSchedule" : "dialog.newSchedule")}
        className="h-[calc(100%-1.75rem)] max-h-none"
      >
        <div data-schedule-panel="sheet" className="flex min-h-0 flex-1 flex-col">
          <SchedulePanelBody {...body} inSheet />
        </div>
      </BottomSheet>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open ? (
          <DialogPortal forceMount>
            <DialogOverlay forceMount className="bg-black/55" />
            <DialogPrimitive.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={focusInstruction}
            >
              <motion.div
                data-schedule-panel="dialog"
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98 }}
                animate={{
                  opacity: 1,
                  scale: 1,
                  transition: { duration: reduceMotion ? 0.12 : 0.22, ease: EASE_ENTER },
                }}
                exit={
                  reduceMotion
                    ? { opacity: 0, transition: { duration: 0.1 } }
                    : { opacity: 0, scale: 0.98, transition: { duration: 0.15, ease: EASE_EXIT } }
                }
                className="fixed inset-0 z-[92] m-auto flex h-fit max-h-[85vh] w-[min(42rem,calc(100vw-3rem))] flex-col overflow-hidden rounded-[1.4rem] border border-border bg-background text-foreground shadow-lg outline-none"
              >
                <SchedulePanelBody {...body} />
              </motion.div>
            </DialogPrimitive.Content>
          </DialogPortal>
        ) : null}
      </AnimatePresence>
    </Dialog>
  );
}
