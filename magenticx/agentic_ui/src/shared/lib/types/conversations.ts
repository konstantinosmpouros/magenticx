// ------------------------------------------------------
// Conversation Schemas from Backend
// ------------------------------------------------------
import type { Agent } from "./agents";
import type { MessageOut } from "./messages";

export type { ArchivedMonths, ConversationGroup, MonthCount } from "../schemas";

/** Which tool calls ask first (plan 39), most careful first. */
export type ApprovalMode = "always_ask" | "ask_changes" | "ask_selected" | "autopilot";

// Raw shape returned by backend for conversations
export type ConversationSummary = {
  id: string;
  /** Its answer waits for the user's decision. Known only to this screen, from the run it follows. */
  isWaiting?: boolean;
  agent: Agent;
  forkedParentId?: string | null;
  forkedMessageId?: string | null;
  /** The conversation this one is nested under (`/btw`); null for one of its own. */
  nestedParentId?: string | null;
  /** The schedule that made it: it is under that schedule's row, not in Recent. */
  scheduledTaskId?: string | null;
  title?: string;
  isPrivate: boolean;
  isArchived?: boolean;
  archivedAt?: Date | null;
  /** Shown in the sidebar's Pinned section instead of its group or Recent. */
  isPinned?: boolean;
  pinnedAt?: Date | null;
  /** The user's own group it is in, also while it is pinned; null: in none. */
  groupId?: string | null;
  /** A new answer not seen on any screen yet, or marked unread by hand. */
  isUnread?: boolean;
  isReported?: boolean;
  reportedAt?: Date | null;
  activeRunId?: string | null;
  isStreaming?: boolean;
  /** The conversation's approval mode; null until switched (your last mode applies). */
  approvalMode?: ApprovalMode | null;
  /** The tools that no longer ask in it ("Allow for this chat"), as tool keys: `server_id/tool`, or a built-in's name. */
  allowedTools?: string[];
  /** Background sub-agent tasks still working (plan 41): busy like a streaming answer. */
  hasActiveTasks?: boolean;
  lastMessage?: string;
  created_at: string;
  updated_at: string;
};

// Backend conversation detail type from API response
export type ConversationDetail = {
  id: string;
  agent: Agent;
  forkedParentId?: string | null;
  forkedMessageId?: string | null;
  /** The conversation this one is nested under (`/btw`); null for one of its own. */
  nestedParentId?: string | null;
  /** The schedule that made it. */
  scheduledTaskId?: string | null;
  title?: string;
  isPrivate: boolean;
  isArchived?: boolean;
  archivedAt?: Date | null;
  /** Shown in the sidebar's Pinned section instead of its group or Recent. */
  isPinned?: boolean;
  pinnedAt?: Date | null;
  isReported?: boolean;
  reportedAt?: Date | null;
  activeRunId?: string | null;
  isStreaming?: boolean;
  /** The conversation's approval mode; null until switched (your last mode applies). */
  approvalMode?: ApprovalMode | null;
  /** The tools that no longer ask in it ("Allow for this chat"), as tool keys. */
  allowedTools?: string[];
  /** Background sub-agent tasks still working (plan 41). */
  hasActiveTasks?: boolean;
  /** The answer that started the latest working task: opening the conversation lands on its branch. */
  activeTaskMessageId?: string | null;
  created_at: Date;
  updated_at: Date;
  messages: MessageOut[];
};

export type ConversationReportPayload = {
  reason: string;
  details?: string;
  messageId?: string | null;
};

/** A page of one month's rows on Archived chats or Shared links; `query` narrows them by title. */
export type MonthPage = { month: string; query: string; page: number; size: number };
