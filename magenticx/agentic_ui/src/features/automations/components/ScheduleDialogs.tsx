import { useState, type ComponentProps } from "react";
import { Trans, useTranslation } from "react-i18next";

import type { Agent } from "@/shared/lib/types";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { ScheduleDialog } from "@/features/automations/components/automations_parts/ScheduleDialog";
import type { useScheduleActions } from "@/features/automations/hooks/useScheduleActions";
import { scheduleName } from "@/features/automations/lib/rows";

/**
 * Editing a schedule and the question before one is deleted, over whatever page
 * is open. The shell mounts this once (`useScheduleActions`).
 */
export function ScheduleDialogs({
  agents,
  editing,
  onCloseEdit,
  onSave,
  deleting,
  onCloseDelete,
  onDelete,
}: { agents: Agent[] } & ReturnType<typeof useScheduleActions>["dialogs"]) {
  const { t } = useTranslation("automations");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ key: string; text: string } | null>(null);

  const save: ComponentProps<typeof ScheduleDialog>["onSubmit"] = async (payload) => {
    if (!editing) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSave(editing.task, payload);
      onCloseEdit();
    } catch (err) {
      // The form keeps what was typed; what went wrong is said above its buttons.
      const text = err instanceof Error && err.message ? err.message : t("errors.generic");
      setError({ key: editing.key, text });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <ScheduleDialog
        open={editing !== null}
        mode="edit"
        formKey={editing?.key ?? "closed"}
        agents={agents}
        initial={editing?.task}
        submitting={submitting}
        submitError={error?.key === editing?.key ? error?.text : null}
        onSubmit={save}
        onClose={onCloseEdit}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) onCloseDelete();
        }}
        title={t("confirm.deleteSchedule.title")}
        description={
          <Trans
            t={t}
            i18nKey={
              deleting?.lastRunConversationId ? "confirm.deleteSchedule.bodyWithChats" : "confirm.deleteSchedule.body"
            }
            values={{ name: deleting ? scheduleName(deleting) : t("confirm.deleteSchedule.fallbackName") }}
            components={{ name: <span className="font-medium text-foreground" /> }}
          />
        }
        confirmLabel={t("confirm.deleteSchedule.confirm")}
        onConfirm={() => (deleting ? onDelete(deleting, false) : undefined)}
        // Offered only when it made one: with no chats both would do the same.
        alternative={
          deleting?.lastRunConversationId
            ? {
                label: t("confirm.deleteSchedule.withChats"),
                onConfirm: () => (deleting ? onDelete(deleting, true) : undefined),
              }
            : undefined
        }
      />
    </>
  );
}
