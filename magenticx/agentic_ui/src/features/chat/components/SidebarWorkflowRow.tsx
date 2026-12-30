import * as React from "react";
import { Workflow as WorkflowIcon } from "lucide-react";
import { useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import type { Workflow } from "@/shared/lib/types";
import { SidebarMenuItem } from "@/shared/ui/sidebar";
import { rowMotion } from "@/features/chat/lib/sidebarMotion";
import { MotionMenuItem, SidebarListRow, SidebarListRowTitle } from "@/features/chat/components/SidebarListRow";

/**
 * A workflow in the sidebar: a conversation's row, with the workflow icon where
 * a conversation has its "⋯". It has no menu — the workflow view is where a
 * workflow is acted on — so the icon does nothing.
 */
function SidebarWorkflowRowImpl({
  workflow,
  isActive,
  index,
  onOpen,
  virtualOffset,
  measureRef,
}: {
  workflow: Workflow;
  isActive: boolean;
  /** Its place in its list: the entrance stagger, and `data-index` when virtualized. */
  index: number;
  onOpen: (workflowId: string) => void;
  /** Set in a virtualized list: where the row is placed (as ConversationRow's). */
  virtualOffset?: number;
  measureRef?: (element: Element | null) => void;
}) {
  const reduceMotion = useReducedMotion();
  const { t } = useTranslation("chat");
  const content = (
    <>
      <SidebarListRow
        isActive={isActive}
        reserveActionSpace
        aria-current={isActive ? "page" : undefined}
        onClick={() => onOpen(workflow.id)}
        tooltip={{
          children: (
            <div className="flex max-w-xs flex-col gap-0.5">
              <span className="text-sm font-medium">{workflow.name}</span>
              {workflow.description && (
                <span className="text-xs leading-snug text-muted-foreground">{workflow.description}</span>
              )}
            </div>
          ),
        }}
      >
        <SidebarListRowTitle>{workflow.name}</SidebarListRowTitle>
        <span className="sr-only">{t("sidebar.workflow")}</span>
      </SidebarListRow>
      <span
        aria-hidden
        data-testid="sidebar-workflow-icon"
        className="pointer-events-none absolute right-1 top-1/2 z-[1] flex size-7 -translate-y-1/2 items-center justify-center text-muted-foreground/70"
      >
        <WorkflowIcon className="size-3.5" />
      </span>
    </>
  );
  if (virtualOffset !== undefined) {
    return (
      <SidebarMenuItem
        ref={measureRef}
        data-index={index}
        data-workflow-id={workflow.id}
        style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${virtualOffset}px)` }}
      >
        {content}
      </SidebarMenuItem>
    );
  }
  return (
    <MotionMenuItem data-motion="row" data-workflow-id={workflow.id} {...rowMotion(reduceMotion, index)}>
      {content}
    </MotionMenuItem>
  );
}

export const SidebarWorkflowRow = React.memo(SidebarWorkflowRowImpl);
