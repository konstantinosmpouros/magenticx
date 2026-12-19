/**
 * A workflow comparison as one compact list: one row per change, read like a
 * sentence ("Added step Post · Tool", "Changed input repo" with only the part
 * that changed under it: "default  a → b"). Steps that only moved on the
 * canvas are one quiet count at the end — the workflow runs the same, so they
 * are never listed by name.
 *
 * Added / removed / changed are told apart by an icon and its words, not by
 * colour alone. Values wrap anywhere (a URL, a repo name).
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, Link2, Link2Off, Minus, Move, Pencil, Plus } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import type {
  WorkflowChangedPart,
  WorkflowComparison,
} from "@/features/workflows/lib/workflowHistory";

type Tone = "added" | "removed" | "changed";

const TONE: Record<Tone, string> = {
  added: "bg-success/10 text-success",
  removed: "bg-destructive/10 text-destructive",
  changed: "bg-primary/10 text-primary",
};

function Value({ children, before = false }: { children: string; before?: boolean }) {
  const { t } = useTranslation("workflows");
  if (!children) return <span className="italic text-muted-foreground">{t("changes.none")}</span>;
  return (
    <span
      className={cn(
        "min-w-0 break-words [overflow-wrap:anywhere]",
        before
          ? "text-muted-foreground line-through decoration-muted-foreground/50"
          : "text-foreground",
      )}
    >
      {children}
    </span>
  );
}

/** "default  a → b" on one line, wrapping only when it must. */
function Part({ part }: { part: WorkflowChangedPart }) {
  const { t } = useTranslation("workflows");
  return (
    <li className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[12px] leading-5">
      {part.label ? (
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{part.label}</span>
      ) : null}
      <span className="sr-only">{t("changes.before")}</span>
      <Value before>{part.before}</Value>
      <ArrowRight className="h-3 w-3 shrink-0 self-center text-muted-foreground" aria-hidden />
      <span className="sr-only">{t("changes.after")}</span>
      <Value>{part.after}</Value>
    </li>
  );
}

function Row({
  tone,
  icon,
  action,
  subject,
  detail,
  parts,
}: {
  tone: Tone;
  icon: ReactNode;
  /** What happened: "Added step". */
  action: string;
  /** To what: the step's, input's or field's name. */
  subject?: ReactNode;
  /** A muted aside: the step's kind, a branch. */
  detail?: string;
  parts?: WorkflowChangedPart[];
}) {
  return (
    <li className="flex gap-2.5 px-3 py-2">
      <span
        className={cn(
          "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md",
          TONE[tone],
        )}
        aria-hidden
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] leading-5">
          <span className="text-muted-foreground">{action}</span>
          {subject ? (
            <>
              {" "}
              <span className="font-medium text-foreground [overflow-wrap:anywhere]">
                {subject}
              </span>
            </>
          ) : null}
          {detail ? <span className="text-muted-foreground"> · {detail}</span> : null}
        </p>
        {parts?.length ? (
          <ul className="mt-0.5 space-y-0.5">
            {parts.map((part) => (
              <Part key={part.key} part={part} />
            ))}
          </ul>
        ) : null}
      </div>
    </li>
  );
}

const ICON = "h-3 w-3";

export function WorkflowChangeList({ comparison }: { comparison: WorkflowComparison }) {
  const { t } = useTranslation("workflows");
  const { fields, steps, connections, inputs } = comparison;
  const rows: ReactNode[] = [];

  for (const f of fields)
    rows.push(
      <Row
        key={`f:${f.label}`}
        tone="changed"
        icon={<Pencil className={ICON} />}
        action={t("draftChanges.row.changed")}
        subject={f.label}
        parts={[{ key: f.label, label: "", before: f.before, after: f.after }]}
      />,
    );
  for (const s of steps.added)
    rows.push(
      <Row
        key={`sa:${s.key}`}
        tone="added"
        icon={<Plus className={ICON} />}
        action={t("draftChanges.row.stepAdded")}
        subject={s.label}
        detail={s.detail}
      />,
    );
  for (const s of steps.removed)
    rows.push(
      <Row
        key={`sr:${s.key}`}
        tone="removed"
        icon={<Minus className={ICON} />}
        action={t("draftChanges.row.stepRemoved")}
        subject={s.label}
        detail={s.detail}
      />,
    );
  for (const r of steps.renamed)
    rows.push(
      <Row
        key={`sn:${r.id}:${r.from}`}
        tone="changed"
        icon={<Pencil className={ICON} />}
        action={t("draftChanges.row.stepRenamed")}
        parts={[{ key: "name", label: "", before: r.from, after: r.to }]}
      />,
    );
  for (const s of steps.changed)
    rows.push(
      <Row
        key={`sc:${s.id}`}
        tone="changed"
        icon={<Pencil className={ICON} />}
        action={t("draftChanges.row.stepChanged")}
        subject={s.label}
        detail={s.kind}
        parts={s.settings.map((setting) => ({ ...setting, label: setting.key }))}
      />,
    );
  for (const c of connections.added)
    rows.push(
      <Row
        key={`ca:${c.key}`}
        tone="added"
        icon={<Link2 className={ICON} />}
        action={t("draftChanges.row.connected")}
        subject={c.label}
        detail={c.detail}
      />,
    );
  for (const c of connections.removed)
    rows.push(
      <Row
        key={`cr:${c.key}`}
        tone="removed"
        icon={<Link2Off className={ICON} />}
        action={t("draftChanges.row.disconnected")}
        subject={c.label}
        detail={c.detail}
      />,
    );
  for (const i of inputs.added)
    rows.push(
      <Row
        key={`ia:${i.key}`}
        tone="added"
        icon={<Plus className={ICON} />}
        action={t("draftChanges.row.inputAdded")}
        subject={i.label}
        detail={i.detail}
      />,
    );
  for (const i of inputs.removed)
    rows.push(
      <Row
        key={`ir:${i.key}`}
        tone="removed"
        icon={<Minus className={ICON} />}
        action={t("draftChanges.row.inputRemoved")}
        subject={i.label}
      />,
    );
  for (const i of inputs.changed)
    rows.push(
      <Row
        key={`ic:${i.key}`}
        tone="changed"
        icon={<Pencil className={ICON} />}
        action={t("draftChanges.row.inputChanged")}
        subject={i.label}
        parts={
          i.parts?.length ? i.parts : [{ key: i.key, label: "", before: i.before, after: i.after }]
        }
      />,
    );

  return (
    <div className="space-y-2">
      {rows.length ? (
        <ul
          className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60"
          data-testid="workflow-change-list"
        >
          {rows}
        </ul>
      ) : null}
      {steps.moved.length ? (
        <p
          className="flex items-center gap-1.5 px-1 text-[12px] text-muted-foreground"
          data-testid="workflow-change-layout"
        >
          <Move className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {t("draftChanges.layout", { count: steps.moved.length })}
        </p>
      ) : null}
    </div>
  );
}
