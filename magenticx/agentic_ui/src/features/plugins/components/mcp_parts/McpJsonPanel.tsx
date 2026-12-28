import { useTranslation } from "react-i18next";

import { useMcpConfigJson } from "@/features/plugins/hooks/useMcpConfigJson";
import { McpJsonEditor } from "./McpJsonEditor";
import { McpJsonReview } from "./McpJsonReview";
import { McpJsonView } from "./McpJsonView";
import { McpJsonSkeleton, McpServersError } from "./McpServersStates";

/**
 * The user's connectors as an mcp.json (plan 46 §4.5): reading the file, editing it, and
 * reviewing the edit before Apply, one step at a time in the same place. It
 * is mounted only while the JSON view is chosen, so leaving it drops a draft
 * (and any key pasted in it) with it.
 */
export function McpJsonPanel({
  userId,
  secretsWindow,
}: {
  userId: string | null;
  secretsWindow: boolean;
}) {
  const { t } = useTranslation("plugins");
  const json = useMcpConfigJson({ userId, secretsWindow });

  if (json.mode === "edit") {
    return (
      <McpJsonEditor
        draft={json.draft}
        check={json.check}
        reviewing={json.reviewing}
        reviewError={json.reviewError}
        onChange={json.changeDraft}
        onReview={() => void json.review()}
        onCancel={json.cancel}
      />
    );
  }
  if (json.mode === "review" && json.preview) {
    return (
      <McpJsonReview
        preview={json.preview}
        values={json.values}
        secretsWindow={secretsWindow}
        applying={json.applying}
        stepUp={json.stepUp}
        onValue={json.setValue}
        onApply={json.apply}
        onBack={json.backToEdit}
      />
    );
  }
  if (json.loading) return <McpJsonSkeleton />;
  if (!json.config) {
    return json.error ? <McpServersError onRetry={json.retry} message={t("json.loadFailed")} /> : null;
  }
  return <McpJsonView config={json.config} onDownload={json.download} onEdit={json.startEditing} />;
}
