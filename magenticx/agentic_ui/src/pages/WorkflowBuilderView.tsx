import { motion, type Variants } from "framer-motion";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import WorkflowBuilderPage from "@/features/workflows/components/builder/WorkflowBuilderPage";
import WorkflowStartPage from "@/features/workflows/pages/WorkflowStartPage";
import { automationsAreaPath } from "@/features/automations/lib/routes";
import {
  FROM_CHAT,
  FROM_PARAM,
  HISTORY_PANEL_PARAM,
  blankWorkflowPath,
  workflowEditPath,
  workflowNewStart,
  workflowPath,
  workflowRunPath,
  workflowTemplatePath,
} from "@/features/workflows/lib/routes";
import {
  findWorkflowTemplate,
  workflowTemplateSpec,
} from "@/features/workflows/lib/starterTemplates";

import { composeDraftState, WORKFLOW_COMPOSE_DRAFT } from "@/features/chat/lib/composeDraft";
import { useChatWorkspaceContext } from "@/app/workspaceContext";
import { usePageEntrance } from "@/shared/hooks/usePageEntrance";

const EASE = [0.22, 1, 0.36, 1] as const;

// The workflow view's entrance (WorkflowView): over the chat, rising in.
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

/** The user's own time zone: a template's cron schedule is read in it. */
const localTimeZone = (): string | null => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
};

/**
 * The workflow builder's route view, for "/workflows/new" and
 * "/workflows/:workflowId/edit".
 *
 * "/workflows/new" alone is the start page (plan 50 R1): Blank opens
 * `?blank=1` (the empty builder), a template `?template=<id>` (the builder
 * seeded from it), "Build it with the agent" a new chat with `/workflow `
 * in its composer (R10); an unknown template id shows the start page again. Each
 * start replaces the start page in history, so Back from the builder goes
 * where the start page was opened from.
 *
 * The builder fills the shell's content area (the builder
 * collapses the sidebar while it is open, restoring it on leave) and only
 * wires the route — the id in; after a save the sidebar's
 * list reloads, a create moves to the edit route (replacing "new", so Back
 * does not reopen an empty builder), Run opens the workflow's view, and a
 * delete — or leaving a workflow never saved — returns to the Automations
 * page's Workflows area, where workflows are listed and created. Leaving a
 * saved workflow opens its view (the back button is labelled with its name).
 * `?panel=history` (the workflow view's History link) opens the builder with
 * its History panel showing. `?from=chat` is a Workflow builder draft opened
 * from its chat tile: Back to chat and Discard return to that conversation.
 */
export default function WorkflowBuilderView() {
  const { reduceMotion, workflows } = useChatWorkspaceContext();
  const navigate = useNavigate();
  const { workflowId } = useParams();
  const [searchParams] = useSearchParams();
  const initialPanel = searchParams.get("panel") === HISTORY_PANEL_PARAM ? "history" : null;
  const fromChat = searchParams.get(FROM_PARAM) === FROM_CHAT;
  const requested = workflowId ? null : workflowNewStart(searchParams);
  const template =
    requested?.kind === "template" ? findWorkflowTemplate(requested.templateId) : null;
  const start = requested?.kind === "start" || (requested?.kind === "template" && !template);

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
      {start ? (
        <WorkflowStartPage
          onBack={() => navigate(automationsAreaPath("workflows"))}
          onBlank={() => navigate(blankWorkflowPath(), { replace: true })}
          onTemplate={(id) => navigate(workflowTemplatePath(id), { replace: true })}
          // "Build it with the agent" (plan 50 R10): a new chat, the composer pre-set to `/workflow `.
          onDescribe={() => navigate("/", { state: composeDraftState(WORKFLOW_COMPOSE_DRAFT) })}
        />
      ) : (
        <WorkflowBuilderPage
          workflowId={workflowId ?? null}
          onSaved={workflows.refresh}
          onCreated={(id) => navigate(workflowEditPath(id), { replace: true })}
          onOpenView={(id) => navigate(workflowPath(id))}
          onOpenRun={(id, runId) => navigate(workflowRunPath(id, runId))}
          onDeleted={() => navigate(automationsAreaPath("workflows"), { replace: true })}
          onExit={(id) => navigate(id ? workflowPath(id) : automationsAreaPath("workflows"))}
          initialPanel={initialPanel}
          // Read once by the builder (its first render), so a create that
          // moves to the edit route keeps the same builder.
          seedSpec={template ? workflowTemplateSpec(template, localTimeZone()) : null}
          fromChat={fromChat}
          // A Workflow builder draft's Back to chat, and where Discard lands.
          onBackToChat={(conversationId) =>
            conversationId ? navigate(`/c/${encodeURIComponent(conversationId)}`) : navigate(-1)
          }
        />
      )}
    </motion.div>
  );
}
