/**
 * A tool step's failure as one short human line under its row — red for a
 * failure, amber for a partial success or "nothing to do" — never the raw
 * message in a monospace box. Written for this app: no shadcn / AI Elements
 * part states a tool's outcome in a sentence; it uses the destructive and
 * warning tokens the rest of the chat uses for the same meanings.
 */
import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { Link, useInRouterContext } from "react-router-dom";
import { CircleAlert, TriangleAlert } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import type { TimelineToolExecution } from "@/shared/lib/types";
import { pluginsPath } from "@/features/plugins/lib/routes";
import { asToolArgs } from "@/features/chat/lib/toolPresentation";
import {
  failureLead,
  failureText,
  humanReason,
  isPartialSuccess,
  mcpFailure,
  ownFailureSentence,
} from "@/features/chat/lib/toolOutcome";

function ErrorLine({
  lead,
  reason,
  tone = "error",
  action,
}: {
  lead: string;
  reason: string;
  tone?: "error" | "warn";
  action?: ReactNode;
}) {
  const Icon = tone === "warn" ? TriangleAlert : CircleAlert;
  return (
    <p
      className={cn(
        "flex items-start gap-1.5 rounded-md px-2.5 py-1.5 text-xs leading-relaxed",
        tone === "warn" ? "bg-warning/[0.08] text-warning" : "bg-destructive/[0.07] text-destructive",
      )}
    >
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0">
        <span className="font-medium">{lead}</span>
        {reason ? ` — ${reason}` : ""}
      </span>
      {action ? <span className="ml-auto shrink-0 pl-2">{action}</span> : null}
    </p>
  );
}

const RECONNECT_CLASS = "rounded font-medium underline underline-offset-2 hover:no-underline focus-ring";

/** Plugins, where a server is signed in again; a plain link outside the router. */
function ReconnectLink() {
  const { t } = useTranslation("chat");
  const routed = useInRouterContext();
  const to = pluginsPath("connector", "yours");
  return routed ? (
    <Link to={to} className={RECONNECT_CLASS}>
      {t("toolViews.reconnect")}
    </Link>
  ) : (
    <a href={to} className={RECONNECT_CLASS}>
      {t("toolViews.reconnect")}
    </a>
  );
}

/**
 * The step's error line, or nothing when it did what it was asked. An MCP
 * server's failure reads by what the user can do: reconnect it, wait for it,
 * or its own first sentence. The canvas tools word their own refusals
 * (`failureText` leaves them out).
 */
export function StepErrorLine({
  tool,
  args,
  title,
  isMcp,
  serverName,
}: {
  tool: TimelineToolExecution;
  args: unknown;
  title: string;
  isMcp: boolean;
  serverName?: string | null;
}) {
  const { t } = useTranslation("chat");
  const raw = failureText(tool);
  if (!raw) return null;
  if (isMcp && tool.state === "output-error") {
    const server = serverName || title.split(" · ")[0];
    const failure = mcpFailure(raw);
    if (failure.kind === "auth") return <ErrorLine lead={t("toolViews.needsReconnecting", { server })} reason="" action={<ReconnectLink />} />;
    if (failure.kind === "timeout") {
      return <ErrorLine lead={
            failure.seconds
              ? t("toolViews.didntAnswerSeconds", { server, seconds: failure.seconds })
              : t("toolViews.didntAnswer", { server })
          } reason="" />;
    }
    return <ErrorLine lead={t("toolViews.failed", { title })} reason={failure.message} />;
  }
  const own = ownFailureSentence(raw);
  if (own) return <ErrorLine lead={own.lead} reason={own.reason} tone={own.warn ? "warn" : "error"} />;
  return (
    <ErrorLine
      lead={failureLead(tool, asToolArgs(args), title)}
      reason={humanReason(raw)}
      tone={isPartialSuccess(tool) ? "warn" : "error"}
    />
  );
}
