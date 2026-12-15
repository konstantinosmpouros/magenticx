/**
 * One unsaved Workflow builder draft on the Automations page's Workflows tab
 * (plan 50), in the shared row anatomy: the workflow icon, its name over its
 * description and "Made in a chat · Updated …", then a "Draft · not live"
 * chip where a workflow shows its run strip and last run — a draft runs on no
 * schedule and by no hand — and a ⋯ menu: Open, Open the chat (when a chat
 * made it), Delete draft (behind the page's confirm; a sheet on a phone). A
 * click on the row opens the builder on the draft.
 */
import * as React from "react";
import { MessageSquare, Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { AutomationRowAction, WorkflowAutomationItem } from "@/shared/lib/types";
import {
  AutomationRowFrame,
  RowBody,
  RowIconTile,
  RowMenu,
} from "@/features/automations/components/automations_parts/AutomationRow";
import { RowStatusChip } from "@/features/automations/components/automations_parts/RowStatusChip";
import { automationKind } from "@/features/automations/lib/kinds";
import { draftStatus, workflowDraftMeta } from "@/features/automations/lib/rows";

export type WorkflowDraftRowProps = {
  item: WorkflowAutomationItem;
  now: Date;
  index: number;
  reduceMotion: boolean;
  /** Open the builder on the draft. */
  onOpen: (workflowId: string) => void;
  /** Open the conversation that made it; offered only when one did. */
  onOpenChat?: (conversationId: string) => void;
  /** Ask to delete it (the page confirms first). */
  onDelete: (workflowId: string) => void;
};

export const WorkflowDraftRow = React.forwardRef<HTMLLIElement, WorkflowDraftRowProps>(
  function WorkflowDraftRow({ item, now, index, reduceMotion, onOpen, onOpenChat, onDelete }, ref) {
    const { t } = useTranslation(["automations", "common"]);
    const { workflow } = item;
    const conversationId = workflow.sourceConversationId ?? null;

    const actions: AutomationRowAction[] = [
      { id: "open", label: t("common:actions.open"), icon: Pencil, onSelect: () => onOpen(workflow.id) },
      ...(conversationId && onOpenChat
        ? [
            {
              id: "chat",
              label: t("actions.openChat"),
              icon: MessageSquare,
              onSelect: () => onOpenChat(conversationId),
            },
          ]
        : []),
      {
        id: "delete",
        label: t("actions.deleteDraft"),
        icon: Trash2,
        danger: true,
        onSelect: () => onDelete(workflow.id),
      },
    ];

    return (
      <AutomationRowFrame ref={ref} kind={item.kind} index={index} reduceMotion={reduceMotion}>
        <RowIconTile icon={automationKind("workflow").icon} />
        <RowBody
          name={workflow.name}
          description={workflow.description}
          meta={workflowDraftMeta(workflow, now)}
          metaTestId="workflow-draft-meta-line"
          onOpen={() => onOpen(workflow.id)}
        />
        <RowStatusChip status={draftStatus()} compact />
        <RowMenu name={workflow.name} actions={actions} />
      </AutomationRowFrame>
    );
  },
);
