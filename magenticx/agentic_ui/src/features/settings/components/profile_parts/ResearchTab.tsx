import { useId, useState, type FormEvent } from "react";
import { Lightbulb, Plus, ShieldCheck, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ResearchPreferences } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { INPUT, SMALL_BUTTON } from "@/shared/lib/consts/panel";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { Segmented } from "@/shared/ui/segmented";
import { Skeleton } from "@/shared/ui/skeleton";
import { InfoCard, SoftPanel } from "@/shared/ui/surfaces";
import { useResearchPreferences } from "@/features/settings/hooks/useResearchPreferences";
import { checkDomain } from "@/features/settings/lib/researchDomains";
import { PrefToggleRow } from "./shared";

/**
 * ResearchTab — Settings → Research (plan 06): how Deep research picks and
 * trusts its sources. Two domain lists the agents service **enforces** on
 * every search and page read (never use / only use), the prefer-primary
 * switch (a **hint** to the model — the badges say which is which), and the
 * defaults for the two questions every research asks (depth, report format).
 * Every change saves at once, optimistically, and rolls back with a toast if
 * the bridge refuses it; removing a domain asks first.
 */

type ListKey = "denyDomains" | "allowDomains";

const DEPTHS = ["quick", "standard", "deep"] as const;
const TEMPLATES = ["executive_summary", "annotated_bibliography", "comparison_matrix", "decision_memo"] as const;

/** "Enforced" / "Hint": what a control does, with an icon so colour is never the only sign. */
function PolicyBadge({ kind }: { kind: "enforced" | "hint" }) {
  const { t } = useTranslation("settings");
  const Icon = kind === "enforced" ? ShieldCheck : Lightbulb;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
        kind === "enforced" ? "bg-success/10 text-success" : "bg-muted text-muted-foreground",
      )}
      data-testid={`research-badge-${kind}`}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {t(`research.badge.${kind}`)}
    </span>
  );
}

function DomainList({
  list,
  domains,
  disabled,
  onAdd,
  onRemove,
}: {
  list: ListKey;
  domains: string[];
  disabled: boolean;
  onAdd: (domain: string) => Promise<boolean>;
  onRemove: (domain: string) => void;
}) {
  const { t } = useTranslation("settings");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const errorId = useId();
  const name = list === "denyDomains" ? "deny" : "allow";
  const title = t(`research.${name}.title`);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const check = checkDomain(draft, domains);
    if (!check.ok) {
      setError(t(`research.error.${check.reason}`));
      return;
    }
    setError(null);
    const saved = await onAdd(check.domain);
    if (saved) setDraft("");
  };

  return (
    <div className="space-y-3 px-4 py-3.5" data-testid={`research-list-${name}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <label htmlFor={inputId} className="text-[13.5px] font-medium text-foreground">
            {title}
          </label>
          <p className="mt-0.5 text-xs text-muted-foreground">{t(`research.${name}.description`)}</p>
        </div>
        <PolicyBadge kind="enforced" />
      </div>
      {domains.length ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={title}>
          {domains.map((domain) => (
            <li
              key={domain}
              className="inline-flex h-8 max-w-full items-center gap-1 rounded-full border border-border/60 bg-background/70 pl-3 pr-1 text-[12.5px] text-foreground"
            >
              <span className="min-w-0 truncate">{domain}</span>
              <button
                type="button"
                onClick={() => onRemove(domain)}
                disabled={disabled}
                aria-label={t("research.remove", { domain })}
                className="touch-hit relative flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">{t("research.empty")}</p>
      )}
      <form className="flex items-start gap-2" onSubmit={submit} noValidate>
        <div className="min-w-0 flex-1">
          <input
            id={inputId}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              if (error) setError(null);
            }}
            placeholder={t("research.placeholder")}
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={300}
            disabled={disabled}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? errorId : undefined}
            className={cn(INPUT, "h-10")}
          />
          {error ? (
            <p id={errorId} role="alert" className="mt-1 text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        <button
          type="submit"
          disabled={disabled || !draft.trim()}
          className={cn(SMALL_BUTTON, "h-10 shrink-0 px-3")}
          aria-label={t("research.addTo", { list: title })}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {t("research.add")}
        </button>
      </form>
    </div>
  );
}

export default function ResearchTab({ userId }: { userId: string | null }) {
  const { t } = useTranslation("settings");
  const { query, preferences, save } = useResearchPreferences(userId);
  const [removing, setRemoving] = useState<{ list: ListKey; domain: string } | null>(null);

  if (!preferences) {
    if (query.isError) {
      return (
        <InfoCard title={t("research.sources.title")}>
          <SoftPanel className="flex items-center justify-between gap-3 px-4 py-3.5">
            <p className="text-sm text-muted-foreground">{t("research.loadFailed")}</p>
            <button type="button" className={SMALL_BUTTON} onClick={() => void query.refetch()}>
              {t("research.retry")}
            </button>
          </SoftPanel>
        </InfoCard>
      );
    }
    return (
      <div className="space-y-4" aria-busy="true" aria-label={t("research.loading")}>
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-36 w-full rounded-[1.4rem]" />
        <Skeleton className="h-24 w-full rounded-[1.4rem]" />
      </div>
    );
  }

  const setList = (list: ListKey, change: (domains: string[]) => string[]) =>
    save((current: ResearchPreferences) => ({ ...current, [list]: change(current[list]) }));

  return (
    <>
      <InfoCard title={t("research.sources.title")} description={t("research.sources.description")}>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          {(["denyDomains", "allowDomains"] as const).map((list) => (
            <DomainList
              key={list}
              list={list}
              domains={preferences[list]}
              disabled={!userId}
              onAdd={(domain) => setList(list, (domains) => [...domains, domain])}
              onRemove={(domain) => setRemoving({ list, domain })}
            />
          ))}
          <PrefToggleRow
            title={t("research.preferPrimary.title")}
            description={t("research.preferPrimary.description")}
            checked={preferences.preferPrimary}
            disabled={!userId}
            onToggle={() => void save((current) => ({ ...current, preferPrimary: !current.preferPrimary }))}
            hint={
              <div className="mt-1.5">
                <PolicyBadge kind="hint" />
              </div>
            }
          />
        </SoftPanel>
      </InfoCard>

      <InfoCard title={t("research.defaults.title")} description={t("research.defaults.description")}>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          <div className="space-y-2 px-4 py-3.5">
            <p className="text-[13.5px] font-medium text-foreground">{t("research.defaults.depth")}</p>
            <Segmented
              value={preferences.defaultDepth}
              ariaLabel={t("research.defaults.depth")}
              options={DEPTHS.map((id) => ({ id, label: t(`research.depth.${id}`) }))}
              onChange={(depth) => void save((current) => ({ ...current, defaultDepth: depth }))}
            />
          </div>
          <div className="space-y-2 px-4 py-3.5">
            <p className="text-[13.5px] font-medium text-foreground">{t("research.defaults.format")}</p>
            <Segmented
              value={preferences.defaultTemplate}
              ariaLabel={t("research.defaults.format")}
              size="sm"
              options={TEMPLATES.map((id) => ({ id, label: t(`research.formatShort.${id}`) }))}
              onChange={(template) => void save((current) => ({ ...current, defaultTemplate: template }))}
            />
            <p className="text-xs text-muted-foreground">{t(`research.formatHint.${preferences.defaultTemplate}`)}</p>
          </div>
        </SoftPanel>
      </InfoCard>

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t("research.removeTitle", { domain: removing?.domain ?? "" })}
        description={t(removing?.list === "allowDomains" ? "research.removeAllowBody" : "research.removeDenyBody")}
        confirmLabel={t("research.removeConfirm")}
        onConfirm={async () => {
          if (!removing) return;
          const { list, domain } = removing;
          // A refused save rolls the list back and says so in a toast.
          await setList(list, (domains) => domains.filter((entry) => entry !== domain));
          setRemoving(null);
        }}
      />
    </>
  );
}
