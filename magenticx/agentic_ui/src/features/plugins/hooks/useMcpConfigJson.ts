import { useCallback, useMemo, useRef, useState } from "react";
import { i18n } from "@/shared/lib/i18n";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { applyMcpConfig, getMcpConfig, previewMcpConfig } from "@/shared/lib/api";
import { toast } from "@/shared/hooks/use-toast";
import { useStepUp } from "@/shared/hooks/useStepUp";
import { triggerBrowserDownload } from "@/shared/lib/download";
import { isQuietPopupOutcome } from "@/shared/lib/popupAuth";
import { toastError } from "@/shared/lib/toast";
import type { McpConfigPreview, McpConfigView, McpJsonMode } from "@/shared/lib/types";
import { checkJson } from "@/features/plugins/lib/mcpJson";
import { mcpServersKey } from "@/shared/hooks/useMcpServerList";
import { mcpConfigKey } from "./useMcpServers";

/**
 * The MCP tab's `mcp.json` view (plan 46 §4.5): read it, copy it, download
 * it; edit it, review what the edit would do, apply it.
 *
 * The file is a view of the registry, rendered by the bridge with every key
 * as `${VARIABLE}`. The bridge also reads an edit (`config/preview`) and
 * applies it in one transaction (`PUT config`); the page only checks that the
 * text is JSON as you type.
 *
 * Secrets: an edited or pasted file may hold a literal key (a vendor's
 * snippet with `"Bearer ghp_…"`), and the review may ask for variable values.
 * Both live only in this hook's state — never a query or mutation cache
 * (which would keep a request's body), never storage — and both are dropped
 * on Apply, on Cancel and when the view unmounts (the JSON panel is mounted
 * only while the JSON view is chosen). The review never shows a
 * value back: it lists servers, actions and the bridge's notes.
 */
export function useMcpConfigJson({
  userId,
  secretsWindow,
}: {
  userId: string | null;
  secretsWindow: boolean;
}) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: mcpConfigKey(userId),
    queryFn: () => getMcpConfig(userId as string),
    enabled: Boolean(userId),
  });
  const stepUp = useStepUp();

  const [mode, setMode] = useState<McpJsonMode>("view");
  const [draft, setDraft] = useState("");
  const [preview, setPreview] = useState<McpConfigPreview | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [applying, setApplying] = useState(false);
  // A review is about the draft it was asked for; a later answer for an older draft is dropped.
  const reviewRun = useRef(0);

  const check = useMemo(() => (mode === "view" ? null : checkJson(draft)), [mode, draft]);

  const reset = useCallback(() => {
    reviewRun.current += 1;
    setMode("view");
    setDraft("");
    setPreview(null);
    setReviewError(null);
    setValues({});
  }, []);

  const startEditing = useCallback(() => {
    setDraft(query.data?.json ?? "");
    setPreview(null);
    setReviewError(null);
    setMode("edit");
  }, [query.data?.json]);

  const changeDraft = useCallback((text: string) => {
    setDraft(text);
    setPreview(null);
  }, []);

  /** Ask the bridge what the draft would change. */
  const review = useCallback(async () => {
    if (!userId || !check?.ok) return;
    const run = ++reviewRun.current;
    setReviewing(true);
    setReviewError(null);
    try {
      const answer = await previewMcpConfig(userId, draft);
      if (run !== reviewRun.current) return;
      setPreview(answer);
      // Keep only values for variables this review still asks for.
      setValues((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([name]) => answer.needsVariables.includes(name))),
      );
      setMode("review");
    } catch (error) {
      if (run === reviewRun.current) {
        setReviewError(error instanceof Error ? error.message : i18n.t("plugins:json.reviewFailed"));
      }
    } finally {
      if (run === reviewRun.current) setReviewing(false);
    }
  }, [userId, check, draft]);

  const setValue = useCallback((name: string, value: string) => {
    setValues((prev) => ({ ...prev, [name]: value }));
  }, []);

  /** Apply the reviewed draft. The typed values leave the page in this one request. */
  const apply = useCallback(() => {
    if (!userId || !preview || preview.errors.length > 0 || applying) return;
    const json = draft;
    const sent = Object.fromEntries(Object.entries(values).filter(([, value]) => value));
    setValues({});
    setApplying(true);
    const carriesSecret = Object.keys(sent).length > 0 || preview.needsStepUp;
    stepUp
      .run(() => applyMcpConfig(userId, json, sent), { required: carriesSecret && !secretsWindow })
      .then((view: McpConfigView) => {
        queryClient.setQueryData(mcpConfigKey(userId), view);
        void queryClient.invalidateQueries({ queryKey: mcpServersKey(userId) });
        const counts = preview.changes.reduce(
          (sum, change) => ({ ...sum, [change.action]: sum[change.action] + 1 }),
          { add: 0, change: 0, remove: 0 },
        );
        toast({
          title: i18n.t("plugins:json.applied"),
          description:
            [
              counts.add ? i18n.t("plugins:json.countAdded_one", { count: counts.add }) : null,
              counts.change ? i18n.t("plugins:json.countChanged", { count: counts.change }) : null,
              counts.remove ? i18n.t("plugins:json.countRemoved", { count: counts.remove }) : null,
            ]
              .filter(Boolean)
              .join(" · ") || i18n.t("plugins:json.nothingChanged"),
        });
        reset();
      })
      .catch((error: unknown) => {
        if (!isQuietPopupOutcome(error)) toastError(toast, i18n.t("plugins:json.applyFailed"), error);
      })
      .finally(() => setApplying(false));
  }, [userId, preview, applying, draft, values, stepUp, secretsWindow, queryClient, reset]);

  const download = useCallback(() => {
    if (!query.data) return;
    triggerBrowserDownload(new Blob([query.data.json], { type: "application/json" }), "mcp.json");
  }, [query.data]);

  const { refetch } = query;
  const retry = useCallback(() => void refetch(), [refetch]);

  return {
    config: query.data ?? null,
    loading: Boolean(userId) && query.isPending,
    error: query.error ? query.error.message || i18n.t("plugins:json.loadFailed") : null,
    retry,
    download,
    mode,
    draft,
    changeDraft,
    check,
    startEditing,
    backToEdit: () => setMode("edit"),
    cancel: reset,
    review,
    reviewing,
    reviewError,
    preview,
    values,
    setValue,
    apply,
    applying,
    stepUp: { pending: stepUp.pending, cancel: stepUp.cancel },
  };
}
