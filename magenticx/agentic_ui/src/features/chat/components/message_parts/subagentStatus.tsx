import {
  Check,
  CircleAlert,
  CircleDashed,
  CircleSlash,
  Clock,
  ListTree,
  Loader2,
  MessageCircleQuestion,
} from "lucide-react";
import type { ReactNode } from "react";

import { i18n } from "@/shared/lib/i18n";

import type { SubagentRunStatus } from "@/shared/lib/types";

// How each sub-agent status reads — label, chip colours, icon. Shared by the
// inline sub-agent card (SubagentContainer) and the agent map, so a status
// looks the same wherever it shows. `label` is read at render, in the
// interface language.
export const STATUS_META: Record<
  SubagentRunStatus,
  { label: string; chip: string; icon: ReactNode }
> = {
  pending: {
    get label() {
      return i18n.t("chat:subagentStatus.pending");
    },
    chip: "bg-muted text-muted-foreground",
    icon: <CircleDashed className="h-3 w-3" aria-hidden="true" />,
  },
  running: {
    get label() {
      return i18n.t("chat:subagentStatus.running");
    },
    chip: "bg-[hsl(var(--subagent-active)/0.12)] text-[hsl(var(--subagent-active))]",
    icon: <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" />,
  },
  awaiting_approval: {
    get label() {
      return i18n.t("chat:subagentStatus.awaiting_approval");
    },
    chip: "bg-warning/15 text-warning",
    icon: <Clock className="h-3 w-3" aria-hidden="true" />,
  },
  // An async task (plan 41) whose own run ended while its sub-agents work on.
  waiting_children: {
    get label() {
      return i18n.t("chat:subagentStatus.waiting_children");
    },
    chip: "bg-[hsl(var(--subagent-active)/0.12)] text-[hsl(var(--subagent-active))]",
    icon: <ListTree className="h-3 w-3" aria-hidden="true" />,
  },
  // One that asked the agent that started it, and waits for the reply (plan 56).
  waiting_parent: {
    get label() {
      return i18n.t("chat:subagentStatus.waiting_parent");
    },
    chip: "bg-[hsl(var(--subagent-active)/0.12)] text-[hsl(var(--subagent-active))]",
    icon: <MessageCircleQuestion className="h-3 w-3" aria-hidden="true" />,
  },
  // Between the Stop click and the cancel landing.
  stopping: {
    get label() {
      return i18n.t("chat:subagentStatus.stopping");
    },
    chip: "bg-muted text-muted-foreground",
    icon: <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" />,
  },
  done: {
    get label() {
      return i18n.t("chat:subagentStatus.done");
    },
    chip: "bg-success/15 text-success",
    icon: <Check className="h-3 w-3" aria-hidden="true" />,
  },
  failed: {
    get label() {
      return i18n.t("chat:subagentStatus.failed");
    },
    chip: "bg-destructive/[0.12] text-destructive",
    icon: <CircleAlert className="h-3 w-3" aria-hidden="true" />,
  },
  cancelled: {
    get label() {
      return i18n.t("chat:subagentStatus.cancelled");
    },
    chip: "bg-muted text-muted-foreground",
    icon: <CircleSlash className="h-3 w-3" aria-hidden="true" />,
  },
};
