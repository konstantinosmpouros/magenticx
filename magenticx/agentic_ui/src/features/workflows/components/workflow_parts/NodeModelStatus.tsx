import { AlertTriangle } from "lucide-react";

import { useModelSpecStatus } from "@/shared/hooks/useProviderData";
import { ProviderLogo } from "@/shared/ui/provider-logo";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";

/**
 * The line an LLM step's card wears in the builder when its model cannot run
 * for this user (plan 47 §3.4): "Needs OpenAI · off", "Needs OpenAI · key
 * rejected". It sits where a subtitle would (an LLM step has none), so the
 * card keeps its height and its handles stay put. Nothing when the model is
 * fine or the lists are still loading.
 */
export function NodeModelStatus({ nodeId, spec }: { nodeId: string; spec: string }) {
  const userId = useWorkflowUserId();
  const status = useModelSpecStatus(userId, spec);
  if (!status) return null;
  return (
    <span
      className="mt-px flex min-w-0 items-center gap-1 text-[11px] font-medium text-destructive"
      title={status.label}
      data-testid={`workflow-node-model-status-${nodeId}`}
    >
      {status.provider ? (
        <ProviderLogo providerId={status.provider} size="xs" className="h-3.5 w-3.5 rounded-[3px] [&_svg]:h-2.5 [&_svg]:w-2.5" />
      ) : (
        <AlertTriangle className="h-2.5 w-2.5 flex-shrink-0" aria-hidden />
      )}
      <span className="truncate">{status.label}</span>
    </span>
  );
}
