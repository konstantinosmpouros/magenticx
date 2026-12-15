import { Bot, Loader2 } from "lucide-react";

import type { WorkflowExecution } from "@/shared/lib/types";
import { PanelSection } from "@/shared/ui/panel";
import { ToolCallList } from "./ToolCallList";
import { useTranslation } from "react-i18next";

/** How much of a running agent's text is shown live (its tail). */
const LIVE_TEXT_CHARS = 600;

/**
 * What an agent step's agent did inside the step (plan 50 R9): the agent by
 * name and its tool calls in the chat's tool views, folded from its nested
 * events (`executionId` `<step>#<n>/agent`, `runReducer`). While it runs, the
 * tail of what it is writing shows under them; the finished answer is the
 * Output tab's.
 */
export function AgentActivity({ execution }: { execution: WorkflowExecution }) {
  const { t } = useTranslation("workflows");
  const agent = execution.agent ?? null;
  const calls = agent?.toolCalls ?? [];
  const running = execution.status === "running";
  const live = running && agent?.text ? agent.text.slice(-LIVE_TEXT_CHARS) : "";
  const name = agent?.name ?? t("agentStep.theAgent");
  return (
    <PanelSection
      label={t("agentStep.label")}
      description={calls.length ? t("agentStep.usedTools", { name, count: calls.length }) : undefined}
    >
      <div className="space-y-3" data-testid="agent-activity">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" aria-hidden>
            <Bot className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13.5px] font-medium text-foreground">{name}</span>
            <span className="block truncate text-[12px] text-muted-foreground">
              {running
                ? t("agentStep.working")
                : execution.status === "waiting"
                  ? t("agentStep.waiting")
                  : t("agentStep.ownTools")}
            </span>
          </span>
          {running ? <Loader2 className="h-4 w-4 flex-shrink-0 text-muted-foreground motion-safe:animate-spin" aria-hidden /> : null}
        </div>
        {calls.length || !running ? <ToolCallList calls={calls} /> : null}
        {live ? (
          <p className="line-clamp-4 whitespace-pre-wrap break-words rounded-xl bg-muted/30 px-3 py-2.5 text-[12.5px] leading-5 text-muted-foreground">
            {live}
          </p>
        ) : null}
      </div>
    </PanelSection>
  );
}
