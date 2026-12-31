import { useEffect } from "react";
import { motion, type Variants } from "framer-motion";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { ErrorState } from "@/features/automations/components/automations_parts/ErrorState";
import { ScheduleFrame, ScheduleNotFound, SchedulePage } from "@/features/automations/components/SchedulePage";
import { scheduleName } from "@/features/automations/lib/rows";
import { AUTOMATIONS_PATH, isSchedulePath } from "@/features/automations/lib/routes";

import { useChatWorkspaceContext } from "@/app/workspaceContext";
import { PRODUCT_NAME } from "@/shared/lib/consts";
import { usePageEntrance } from "@/shared/hooks/usePageEntrance";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

const EASE = [0.22, 1, 0.36, 1] as const;

// Same entrance as the other pages over the chat (AutomationsView, WorkflowView).
const PAGE: Variants = {
  hidden: { opacity: 0, y: 18, scale: 0.985 },
  shown: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.42, ease: EASE } },
  exit: { opacity: 0, y: 12, scale: 0.99, transition: { duration: 0.26, ease: "easeIn" } },
};

const PAGE_FADE: Variants = {
  hidden: { opacity: 0 },
  shown: { opacity: 1, transition: { duration: 0.15 } },
  exit: { opacity: 0, transition: { duration: 0.12 } },
};

/**
 * "/schedules/:scheduleId": a schedule none of whose runs has a chat yet. As soon
 * as one has (also after Run now) this gives its place to that chat, so Back
 * never lands on it again.
 */
export default function ScheduleView() {
  const { t } = useTranslation("automations");
  const { reduceMotion, automations, scheduleActions } = useChatWorkspaceContext();
  const { scheduleId } = useParams();
  const navigate = useNavigate();
  const { key, pathname } = useLocation();
  const tasks = useWorkspaceStore((s) => s.scheduledTasks);
  const task = tasks?.find((one) => one.id === scheduleId);
  const chatId = task?.lastRunConversationId ?? null;

  // The path is checked because this stays mounted for its exit: it must not
  // pull the user back from where they went meanwhile.
  const isHere = isSchedulePath(pathname);
  useEffect(() => {
    if (chatId && isHere) navigate(`/c/${chatId}`, { replace: true });
  }, [chatId, isHere, navigate]);

  // The tab reads like the page while it is open; what it said comes back on the way out.
  const name = task && scheduleName(task);
  useEffect(() => {
    if (!name) return;
    const previous = document.title;
    document.title = `${name} · ${PRODUCT_NAME}`;
    return () => {
      document.title = previous;
    };
  }, [name]);

  // Opened from a link there is nothing behind it.
  const goBack = () => (key === "default" ? navigate(AUTOMATIONS_PATH) : navigate(-1));
  const pageInitial = usePageEntrance();

  return (
    <motion.div
      // z-30 like the other pages: under the mobile sidebar (z-40/50).
      className="absolute inset-0 z-30 origin-top bg-background"
      variants={reduceMotion ? PAGE_FADE : PAGE}
      initial={pageInitial}
      animate="shown"
      exit="exit"
    >
      <ScheduleFrame onBack={goBack}>
        {task ? (
          chatId ? null : (
            <SchedulePage
              task={task}
              actions={scheduleActions.actions}
              onOpenRun={(run) => navigate(`/c/${run.conversationId}`)}
            />
          )
        ) : tasks ? (
          <ScheduleNotFound onBack={() => navigate(AUTOMATIONS_PATH)} />
        ) : automations.error ? (
          <div className="mt-6">
            <ErrorState message={automations.error} onRetry={() => void automations.refresh()} />
          </div>
        ) : (
          <div aria-busy="true" aria-label={t("page.loadingSchedules")} className="mt-5 space-y-3">
            <div className="loading-skeleton h-7 w-2/5 rounded-full" />
            <div className="loading-skeleton h-4 w-1/4 rounded-full" />
          </div>
        )}
      </ScheduleFrame>
    </motion.div>
  );
}
