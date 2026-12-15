import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Agent } from "@/shared/lib/types";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { useAgentsPage } from "@/features/agents/context";
import { AgentsIndex } from "@/features/agents/components/gallery/AgentsIndex";
import { PageHeader } from "@/shared/ui/page-header";
import { usePageTitle } from "@/features/agents/hooks/usePageChrome";
import { PRIMARY_BUTTON } from "@/features/agents/lib/styles";
import { useExportAgent } from "@/features/agents/hooks/useExportAgent";
import { buildAgentCards } from "@/features/agents/lib/gallery";
import { agentEditPath, agentPath, newAgentPath } from "@/features/agents/lib/routes";

/**
 * `/agents` — every agent the user can chat with, platform and their own, and
 * the way in to building one. A card opens the agent's page; a custom agent's
 * menu edits, duplicates, exports or deletes it.
 */
export default function AgentsGallery() {
  const { userId, agents, userAgents } = useAgentsPage();
  const { t } = useTranslation("agents");
  const navigate = useNavigate();
  const { exportAgent } = useExportAgent(userId);
  const [pendingDelete, setPendingDelete] = useState<Agent | null>(null);

  usePageTitle(t("gallery.title"));

  const cards = useMemo(
    () => buildAgentCards(agents, userAgents.myAgents),
    [agents, userAgents.myAgents],
  );
  const canAuthor = Boolean(userId);

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={t("gallery.title")}
        subtitle={t("gallery.subtitle")}
        actions={
          canAuthor ? (
            <button
              type="button"
              data-tour="agents-new"
              onClick={() => navigate(newAgentPath())}
              className={PRIMARY_BUTTON}
            >
              <Plus className="h-4 w-4" aria-hidden />
              <span className="max-[380px]:sr-only">{t("gallery.newAgent")}</span>
            </button>
          ) : null
        }
      />

      <div className="scrollbar-muted min-h-0 flex-1 overflow-y-auto px-4 sm:px-6">
        <div className="mx-auto w-full max-w-5xl pb-10 pt-2">
          <AgentsIndex
            cards={cards}
            canAuthor={canAuthor}
            busyAgentId={userAgents.busyAgentId}
            onOpen={(agent) => navigate(agentPath(agent.id))}
            onCreate={() => navigate(newAgentPath())}
            onEdit={(agent) => navigate(agentEditPath(agent.id))}
            onDuplicate={(agent) => navigate(newAgentPath(agent.id))}
            onExport={(agent) => void exportAgent(agent)}
            onDelete={setPendingDelete}
          />
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        title={
          pendingDelete ? t("gallery.delete.title", { name: pendingDelete.name }) : t("gallery.delete.titleFallback")
        }
        description={t("gallery.delete.description")}
        confirmLabel={t("gallery.delete.confirm")}
        onConfirm={async () => {
          if (pendingDelete) await userAgents.deleteAgent(pendingDelete.id);
        }}
      />
    </div>
  );
}
