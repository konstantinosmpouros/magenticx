import { ModelPicker } from "@/shared/ui/model-picker";
import { StatusChip } from "@/shared/ui/status-chip";
import { useModelSpecStatus, useProviderList, useProviderModels } from "@/shared/hooks/useProviderData";
import type { WorkflowFormField } from "@/shared/lib/types";
import { fieldDomId } from "@/features/workflows/lib/builder/ids";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";

/**
 * An LLM step's model, in its inspector header: the shared picker in its
 * compact pill (plan 47's picker rule — only models of the user's active
 * providers, grouped, with context window and reasoning), and beside it the
 * chip that says why a saved model cannot run ("Needs OpenAI · off").
 */
export function LlmModelPicker({
  nodeId,
  field,
  value,
  onChange,
  invalid,
}: {
  nodeId: string;
  field: WorkflowFormField;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}) {
  const userId = useWorkflowUserId();
  const models = useProviderModels(userId);
  const providers = useProviderList(userId);
  const status = useModelSpecStatus(userId, value);
  return (
    <>
      <ModelPicker
        id={fieldDomId(nodeId, `config.${field.key}`)}
        variant="compact"
        aria-label={field.label}
        value={value}
        groups={models.data ?? []}
        providers={providers.data ?? []}
        loading={models.isPending && Boolean(userId)}
        error={models.isError ? "Couldn't load the models." : null}
        onRetry={() => void models.refetch()}
        onChange={(spec) => {
          if (spec) onChange(spec);
        }}
        invalid={invalid}
      />
      {status ? <StatusChip tone="destructive" label={status.label} providerId={status.provider} /> : null}
    </>
  );
}
