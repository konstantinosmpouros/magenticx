import {
  Activity,
  BookOpen,
  Bot,
  Brain,
  CircleStop,
  FileCheck2,
  FileX2,
  FolderOpen,
  Image,
  ListChecks,
  MessageSquarePlus,
  MessageSquareReply,
  MessagesSquare,
  Pencil,
  Search,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import { i18n } from "../i18n";

/**
 * How a tool call is presented in the chain of thought.
 *
 * Most tools render generically: the raw tool name, the arguments, then the
 * result. A few read better with a human label and without their arguments —
 * `view_image` is the clear case, where the path is noise and the picture is
 * the whole point.
 *
 * Keyed by the tool name the agents service emits, so an unlisted tool keeps
 * the generic treatment and nothing has to be registered here to work.
 */
export type ToolPresentation = {
  /** Shown instead of the raw tool name. Omit to keep the name as-is. */
  label?: string;
  /**
   * Icon for the chain-of-thought step, replacing the generic wrench. Only
   * worth setting where the glyph says something the label does not — a row of
   * identical wrenches gives the eye nothing to scan by.
   */
  icon?: LucideIcon;
  /**
   * An icon that depends on the call's arguments, where one tool does two
   * opposite things (`review_suggestions`: accept or reject). Wins over `icon`
   * when it returns one.
   */
  iconFor?: (args: Record<string, unknown> | null) => LucideIcon | undefined;
};

export const TOOL_PRESENTATION: Record<string, ToolPresentation> = {
  // Icon only: these names are already what an engineer wants to read, so
  // there is nothing to relabel — the glyph is the whole addition.
  //
  // Grouped by what the step *did*, not by tool name: both searches share one
  // glyph, both writes share another, and everything that touches durable
  // memory shares a third. Scanning a long chain of thought is the job.
  read_file: { icon: BookOpen },
  ls: { icon: FolderOpen },
  // Searching the filesystem — `grep` by content, `glob` by name.
  grep: { icon: Search },
  glob: { icon: Search },
  // Writing to it.
  write_file: { icon: Pencil },
  edit_file: { icon: Pencil },
  execute: { icon: SquareTerminal },
  // Durable memory across conversations.
  remember: { icon: Brain },
  forget: { icon: Brain },
  search_past_conversations: { icon: Brain },
  // A human label and its own glyph: the step shows the image alone.
  view_image: {
    get label() {
      return i18n.t("common:lib.tools.viewImage");
    },
    icon: Image,
  },
  // Background sub-agent tasks (plan 41). A launch and an update are normally
  // the task's own card; they show as a step only when the call failed.
  start_async_task: { icon: Bot },
  update_async_task: { icon: Bot },
  check_async_task: { icon: Activity },
  list_async_tasks: { icon: ListChecks },
  cancel_async_task: { icon: CircleStop },
  // Canvas comments (plan 44 v2): the one read, a reply under a thread, a new thread.
  list_comments: {
    get label() {
      return i18n.t("common:lib.tools.listComments");
    },
    icon: MessagesSquare,
  },
  reply_to_comment: {
    get label() {
      return i18n.t("common:lib.tools.replyToComment");
    },
    icon: MessageSquareReply,
  },
  add_comment: {
    get label() {
      return i18n.t("common:lib.tools.addComment");
    },
    icon: MessageSquarePlus,
  },
  // The user's pending suggestions (plan 44, Phase 4.6), accepted or rejected
  // on their request: a document with a tick, or with a cross.
  review_suggestions: {
    get label() {
      return i18n.t("common:lib.tools.reviewSuggestions");
    },
    icon: FileCheck2,
    iconFor: (args) => (args?.decision === "reject" ? FileX2 : FileCheck2),
  },
};

export const toolLabel = (name: string): string => TOOL_PRESENTATION[name]?.label ?? name;

/** Icon for this tool's step, or undefined to keep the generic one. */
export const toolIcon = (name: string): LucideIcon | undefined => TOOL_PRESENTATION[name]?.icon;

/** Icon for one call's step: from its arguments where they decide it (`iconFor`), else the tool's own. */
export const toolIconFor = (name: string, args: Record<string, unknown> | null): LucideIcon | undefined =>
  TOOL_PRESENTATION[name]?.iconFor?.(args) ?? toolIcon(name);
