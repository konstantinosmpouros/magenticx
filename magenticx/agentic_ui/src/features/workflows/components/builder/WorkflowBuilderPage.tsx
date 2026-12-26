import * as React from "react";
import { Loader2 } from "lucide-react";

import { TooltipProvider } from "@/shared/ui/tooltip";
import type { Workflow, WorkflowBuilderPageProps, WorkflowSpec } from "@/shared/lib/types";
import { useWorkflow } from "@/features/workflows/hooks/useWorkflow";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";
import { useProviderModels } from "@/shared/hooks/useProviderData";
import { defaultModelSpec } from "@/shared/lib/providers";
import { useSidebarFocusMode } from "@/features/workflows/hooks/useSidebarFocusMode";
import { useWorkflowCatalog } from "@/features/workflows/hooks/useWorkflowCatalog";
import { newWorkflowSpec, withDefaultModel } from "@/features/workflows/lib/builder/draft";
import { WorkflowLoadError } from "../workflow_view_parts/ViewStates";
import { WorkflowBuilderWorkspace } from "./WorkflowBuilderWorkspace";
import { useTranslation } from "react-i18next";

/**
 * `/workflows/new` and `/workflows/:workflowId/edit` (plan 38, step 3).
 *
 * Gathers what the builder starts from — the workflow's draft (edit; plan
 * 50 R5: the draft, not the live spec), a starter template's (`seedSpec`,
 * from the start page) or a new, empty one (no name, no steps), and the step
 * catalogue — and wires where it goes after. A new workflow is created by
 * its first autosave (origin `template` for a template's); that moves the URL
 * to its edit route without remounting the builder: the workflow it just
 * made is kept here, so the edit route does not load it again.
 *
 * A draft the Workflow builder made in a chat (`origin` agent, `status`
 * draft, plan 50 R10) opens with the "Draft from chat" banner: Save /
 * Discard, and Back to chat when it came from its chat tile (`fromChat`).
 *
 * Focus mode: while the builder is open the app sidebar is collapsed, so the
 * canvas gets the width (still toggleable; restored on leave).
 */
export function WorkflowBuilderPage({
  workflowId,
  onSaved,
  onCreated,
  onOpenView,
  onOpenRun,
  onDeleted,
  onExit,
  initialPanel = null,
  seedSpec = null,
  fromChat = false,
  onBackToChat,
}: WorkflowBuilderPageProps) {
  const { t } = useTranslation("workflows");
  useSidebarFocusMode();
  const catalog = useWorkflowCatalog();
  // The workflow this page created: the edit route that follows is already open.
  const [created, setCreated] = React.useState<Workflow | null>(null);
  const continuing = Boolean(workflowId && created?.id === workflowId);
  const { workflow, isLoading, error } = useWorkflow(continuing ? "" : (workflowId ?? ""));
  // A template's LLM steps start on the user's default model, so it waits for
  // the model list (a list that can't be read leaves them as they are).
  const userId = useWorkflowUserId();
  const models = useProviderModels(userId);
  const modelsReady = !userId || !models.isPending;
  // Set once: the route remounts the page for another template.
  const [fresh, setFresh] = React.useState<WorkflowSpec | null>(() => (seedSpec ? null : newWorkflowSpec()));
  if (!fresh && seedSpec && modelsReady) {
    const model = defaultModelSpec(models.data ?? []);
    setFresh({ ...seedSpec, nodes: seedSpec.nodes.map((node) => withDefaultModel(node, model)) });
  }

  const handleSaved = React.useCallback(
    (saved: Workflow | null) => {
      onSaved();
      if (saved && !workflowId) setCreated(saved);
    },
    [onSaved, workflowId],
  );

  if (workflowId && !continuing) {
    // A chat tile's draft that was discarded, or swept after 30 days unsaved.
    if (error && !workflow)
      return <WorkflowLoadError message={fromChat ? t("builderPage.draftGone", { days: 30 }) : error} />;
    if (isLoading || !workflow) return <PageLoading />;
  }

  if (!fresh) return <PageLoading />;

  const editing = workflowId && !continuing ? workflow : null;
  const initialSpec: WorkflowSpec =
    editing?.draft ?? editing?.spec ?? (editing ? { ...fresh, name: editing.name } : fresh);
  const known = editing ?? created;
  // One builder from the new page through its first save: same key, no remount.
  const key = editing ? `edit:${editing.id}` : "draft";

  return (
    <TooltipProvider delayDuration={200}>
      <WorkflowBuilderWorkspace
        key={key}
        workflowId={editing?.id ?? created?.id ?? null}
        initialSpec={initialSpec}
        draftRev={known?.draftRev ?? 0}
        liveVersionNo={known?.liveVersionNo ?? null}
        latestVersionNo={known?.latestVersionNo ?? null}
        liveSpec={known?.spec ?? null}
        origin={known?.origin ?? (seedSpec ? "template" : "user")}
        notify={known?.notify ?? null}
        initialSchedule={known?.schedule ?? null}
        catalog={catalog.catalog}
        catalogLoading={catalog.isLoading}
        catalogError={catalog.error}
        onRetryCatalog={catalog.retry}
        backLabel={editing ? editing.name : "Back"}
        onExit={() => onExit(editing?.id ?? created?.id ?? null)}
        onSaved={handleSaved}
        onCreated={onCreated}
        onOpenView={onOpenView}
        onOpenRun={onOpenRun}
        onDeleted={onDeleted}
        initialPanel={editing ? initialPanel : null}
        // A Workflow builder draft not saved yet: the "Draft from chat" banner (plan 50 R10).
        chatDraft={
          editing && editing.origin === "agent" && editing.status === "draft"
            ? { conversationId: fromChat ? (editing.sourceConversationId ?? null) : null }
            : null
        }
        onBackToChat={onBackToChat}
      />
    </TooltipProvider>
  );
}

function PageLoading() {
  const { t } = useTranslation("workflows");
  return (
    <div className="flex h-full items-center justify-center text-muted-foreground" aria-busy="true" aria-label={t("builderPage.loading")}>
      <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
    </div>
  );
}

export default WorkflowBuilderPage;
