import { useId, useState } from "react";
import { Info, Loader2, PauseCircle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/shared/ui/model-picker";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { Skeleton } from "@/shared/ui/skeleton";
import { modelName, modelProviderName } from "@/shared/lib/providers";
import { cn } from "@/shared/lib/utils";
import type { EmbeddingModelChoice, Provider } from "@/shared/lib/types";
import { searchModelLine, type SearchModelLine } from "@/features/settings/lib/searchModel";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";

const LINE_ICONS = {
  indexing: Loader2,
  paused: PauseCircle,
  none: Info,
  choose: Info,
} as const;

/**
 * One status line of the Memory card (the search model's, or the reason under
 * "Reference chat history"): an icon by kind — never colour alone — and, when
 * it sends the user to Settings → Providers, that link with an invisible 44px
 * hit area.
 */
export function SearchModelStatusLine({
  line,
  onOpenProviders,
  id,
  className,
}: {
  line: SearchModelLine;
  onOpenProviders?: () => void;
  id?: string;
  className?: string;
}) {
  const Icon = LINE_ICONS[line.kind];
  return (
    <p
      id={id}
      className={cn("flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground", className)}
      data-search-line={line.kind}
    >
      <Icon
        className={cn(
          "mt-0.5 h-3.5 w-3.5 shrink-0",
          line.kind === "indexing" && "motion-safe:animate-spin",
        )}
        aria-hidden
      />
      <span className="min-w-0">
        {line.lead}
        {line.link ? (
          onOpenProviders ? (
            <button
              type="button"
              onClick={onOpenProviders}
              className="relative rounded font-medium text-primary underline-offset-2 after:absolute after:-inset-y-3 after:inset-x-0 after:content-[''] hover:underline focus-ring"
            >
              {line.linkText}
            </button>
          ) : (
            line.linkText
          )
        ) : null}
        {line.tail}
      </span>
    </p>
  );
}

/**
 * Settings → Personalization → Memory's "Search model" row (plan 47 phase 4):
 * the embedding model conversation search runs on, picked with the shared
 * ModelPicker among the user's active providers that offer one (OpenAI,
 * Google, a server that lists one). The bridge's automatic choice is the
 * default and is what the row shows until the user picks another.
 *
 * A change re-embeds every message on the new provider's key, so it is
 * confirmed first; the bridge does it in the background and the status line
 * counts the messages still waiting.
 */
export function SearchModelRow({
  choice,
  loading,
  error,
  onRetry,
  providers,
  onChoose,
  onOpenProviders,
}: {
  choice: EmbeddingModelChoice | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  /** The provider list, for the name and state of a chosen model whose provider is off. */
  providers: readonly Provider[];
  /** Apply a new model; rejects on failure (the dialog stays open). */
  onChoose: (spec: string) => Promise<void>;
  onOpenProviders?: () => void;
}) {
  const { t } = useTranslation("settings");
  const statusId = useId();
  const [pending, setPending] = useState<string | null>(null);
  const groups = choice?.providers ?? [];
  const spec = choice?.spec ?? "";
  const line = choice ? searchModelLine(choice, providers) : null;
  const pendingName = pending ? modelName(groups, pending) : "";
  const pendingProvider = pending ? modelProviderName(groups, providers, pending) : "";

  return (
    <div className="px-4 py-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <p className="text-[13.5px] font-medium text-foreground">{t("searchModel.row.title")}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t("searchModel.row.description")}
          </p>
        </div>
        <ModelPicker
          value={spec}
          groups={groups}
          providers={providers}
          onChange={(next) => {
            if (next && next !== spec) setPending(next);
          }}
          loading={loading && !choice}
          error={error}
          onRetry={onRetry}
          // Nothing to pick: the status line says how to get a model.
          disabled={Boolean(choice) && groups.length === 0 && !spec}
          placeholder={choice && groups.length === 0 ? t("searchModel.row.noneAvailable") : t("searchModel.row.choose")}
          aria-label={t("searchModel.row.title")}
          aria-describedby={line ? statusId : undefined}
          menuClassName={PREMIUM_MENU_CLASS}
          className="sm:w-[21rem] sm:shrink-0"
        />
      </div>
      {line ? (
        <SearchModelStatusLine line={line} id={statusId} onOpenProviders={onOpenProviders} className="mt-3" />
      ) : loading ? (
        <Skeleton className="mt-3 h-3.5 w-44 rounded" />
      ) : null}

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        destructive={false}
        title={t("searchModel.row.confirmTitle", { model: pendingName })}
        description={t("searchModel.row.confirmBody", { provider: pendingProvider })}
        confirmLabel={t("searchModel.row.confirm")}
        onConfirm={async () => {
          if (pending) await onChoose(pending);
        }}
      />
    </div>
  );
}
