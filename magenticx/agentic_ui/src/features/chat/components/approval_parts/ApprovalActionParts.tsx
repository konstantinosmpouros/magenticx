import { useTranslation } from "react-i18next";
import { Bot } from "lucide-react";

import type { ApprovalAction, ApprovalTone } from "@/features/chat/lib/approvalActions";
import { SiteIcon } from "@/shared/ui/site-icon";
import { cn } from "@/shared/lib/utils";

/**
 * The pieces every approval row is made of: the tool's tile (its tone says how
 * far the call reaches, so no label has to; an MCP tool's tile carries its
 * server's mark), the ask as one sentence, and the line of short facts under it.
 */

const TILE: Record<ApprovalTone, string> = {
  neutral: "bg-muted text-foreground/75",
  info: "bg-info/10 text-info",
  warning: "bg-warning/12 text-warning",
  danger: "bg-destructive/10 text-destructive",
};

/**
 * A server's mark sits on a white plate in every theme (brand marks are drawn
 * for a light page), so the tone moves to the plate's outline.
 */
const PLATE: Record<ApprovalTone, string> = {
  neutral: "ring-border",
  info: "ring-info/45",
  warning: "ring-warning/55",
  danger: "ring-destructive/55",
};

/**
 * An MCP server's mark: the catalogue's logo, else its site's icon (fetched
 * through our own origin by `SiteIcon`, its initial when there is none).
 */
function ServerMark({ server, size }: { server: NonNullable<ApprovalAction["server"]>; size: "md" | "sm" }) {
  if (server.logo) {
    return (
      <img
        src={server.logo}
        alt=""
        draggable={false}
        className={cn("object-contain", size === "md" ? "size-5" : "size-4")}
      />
    );
  }
  return server.site ? <SiteIcon site={server.site} size={size === "md" ? 20 : 16} /> : null;
}

export function ApprovalToolTile({ action, size = "md" }: { action: ApprovalAction; size?: "md" | "sm" }) {
  const Icon = action.icon;
  const mark = action.server ? <ServerMark server={action.server} size={size} /> : null;
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center",
        size === "md" ? "h-9 w-9 rounded-[0.7rem]" : "h-7 w-7 rounded-lg",
        mark ? cn("bg-logo-plate ring-1 ring-inset", PLATE[action.tone]) : TILE[action.tone],
      )}
    >
      {mark ?? <Icon className={size === "md" ? "h-[18px] w-[18px]" : "h-[15px] w-[15px]"} strokeWidth={1.9} />}
    </span>
  );
}

/** The ask as one sentence, its subject set apart: a quoted query, a path in mono. */
export function ApprovalSentence({ action, className }: { action: ApprovalAction; className?: string }) {
  const { verb, subject } = action;
  return (
    <span className={cn("min-w-0 break-words", className)}>
      {verb}
      {subject ? " " : null}
      {subject?.style === "mono" ? (
        <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.86em] font-medium text-foreground">
          {subject.text}
        </code>
      ) : subject?.style === "quote" ? (
        <span className="text-foreground">“{subject.text}”</span>
      ) : subject ? (
        <span className="text-foreground">{subject.text}</span>
      ) : null}
    </span>
  );
}

/**
 * Who is asking, above the ask, when it is not the chat's own agent: a
 * sub-agent task's card sits inline in the task, so it names the sub-agent and
 * the work it was given. One line; the task's text is cut, whole in its title.
 */
export function ApprovalAsker({ name, task }: { name: string; task?: string }) {
  const { t } = useTranslation("chat");
  return (
    <p className="mb-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <Bot className="h-3.5 w-3.5 shrink-0" strokeWidth={1.9} aria-hidden />
      <span className="shrink-0">
        <span className="sr-only">{t("approval.askedBy")}</span>
        <span className="font-medium text-foreground/80">{name}</span>
      </span>
      {task ? (
        <span className="min-w-0 truncate" title={task}>
          <span aria-hidden className="text-muted-foreground/50">· </span>
          {task}
        </span>
      ) : null}
    </p>
  );
}

/** "+16 · Markdown · 16 lines": the facts worth a glance, joined with dots. */
export function ApprovalMeta({ action, extra }: { action: ApprovalAction; extra?: string }) {
  const items = extra ? [...action.meta, extra] : action.meta;
  if (!items.length && !action.stats) return null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
      {action.stats ? (
        <span className="font-mono tabular-nums">
          <span className="text-success">+{action.stats.add}</span>
          {action.stats.del ? <span className="text-destructive"> −{action.stats.del}</span> : null}
        </span>
      ) : null}
      {items.map((item, i) => (
        <span key={`${i}-${item}`} className="flex items-center gap-1.5">
          {i > 0 || action.stats ? (
            <span aria-hidden className="text-muted-foreground/50">
              ·
            </span>
          ) : null}
          {item}
        </span>
      ))}
    </span>
  );
}
