import {
  Activity,
  Archive,
  ArchiveRestore,
  Bell,
  BookMarked,
  BookOpen,
  Bot,
  Boxes,
  Brain,
  CalendarClock,
  CalendarPlus,
  CalendarX2,
  ChartColumn,
  CircleStop,
  ClipboardCheck,
  ClipboardList,
  FileCheck2,
  FileX2,
  FlaskConical,
  FolderOpen,
  Globe,
  History,
  Image,
  ListChecks,
  ListTodo,
  MessageCircleQuestion,
  MessageSquarePlus,
  MessageSquareReply,
  MessagesSquare,
  MessageSquareText,
  NotebookPen,
  Pencil,
  Pin,
  PinOff,
  Presentation,
  ScanSearch,
  Search,
  Send,
  Sparkles,
  SlidersHorizontal,
  SquareTerminal,
  PanelsTopLeft,
  Workflow,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { i18n } from "../i18n";

/**
 * How a tool call is presented in the chain of thought.
 *
 * Every tool of our own agents has a name in people's words (`common:lib.tools`,
 * keyed by the tool's name) and an icon here; a test reads the agents service's
 * sources and fails for one that has neither. Any other tool — a connector's,
 * an MCP server's — keeps the generic treatment, so nothing has to be
 * registered here for it to work.
 */
type ToolPresentation = {
  /** Icon for the chain-of-thought step, replacing the generic wrench. */
  icon: LucideIcon;
  /**
   * An icon that depends on the call's arguments, where one tool does two
   * opposite things (`review_suggestions`: accept or reject). Wins over `icon`
   * when it returns one.
   */
  iconFor?: (args: Record<string, unknown> | null) => LucideIcon | undefined;
};

export const TOOL_PRESENTATION = {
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
  view_image: { icon: Image },
  web_search: { icon: Globe },
  write_todos: { icon: ListTodo },
  render_chart: { icon: ChartColumn },
  present_artifact: { icon: Presentation },
  // A live page: the build begins, then a version of it is shown.
  start_page: { icon: PanelsTopLeft },
  present_page: { icon: PanelsTopLeft },
  create_skill: { icon: Sparkles },
  ask_user: { icon: MessageCircleQuestion },
  // Sub-agents (plans 41 and 56). A launch is normally the sub-agent's own
  // card, a message and a look into a session a row of the conversation
  // (AgentTalk); they show as a step only when the call failed or was refused.
  start_async_task: { icon: Bot },
  message_agent: { icon: Send },
  check_subagent: { icon: ScanSearch },
  list_async_tasks: { icon: ListChecks },
  cancel_async_task: { icon: CircleStop },
  // The names these had before, in saved conversations.
  check_session: { icon: ScanSearch },
  task: { icon: Bot },
  update_async_task: { icon: Bot },
  check_async_task: { icon: Activity },
  // The user's own conversations (plan 57): start one, or tidy them.
  start_conversation: { icon: MessageSquarePlus },
  list_conversations: { icon: MessageSquareText },
  rename_conversations: { icon: Pencil },
  pin_conversations: { icon: Pin, iconFor: (args) => (args?.pinned === false ? PinOff : Pin) },
  archive_conversations: {
    icon: Archive,
    iconFor: (args) => (args?.archived === false ? ArchiveRestore : Archive),
  },
  // Earlier in this chat, before it was compacted.
  look_back: { icon: History },
  // The app itself: its user guide, and what the user has set up in it.
  user_guide: { icon: BookMarked },
  user_setup: { icon: SlidersHorizontal },
  // A notification on the user's own phone, while the agent works.
  notify_user: { icon: Bell },
  // Tools the agent looks up when it needs them (plan 59).
  discover_tools: { icon: Search },
  load_tools: { icon: Wrench },
  // Canvas comments (plan 44 v2): the one read, a reply under a thread, a new thread.
  list_comments: { icon: MessagesSquare },
  reply_to_comment: { icon: MessageSquareReply },
  add_comment: { icon: MessageSquarePlus },
  // The user's pending suggestions (plan 44, Phase 4.6), accepted or rejected
  // on their request: a document with a tick, or with a cross.
  review_suggestions: {
    icon: FileCheck2,
    iconFor: (args) => (args?.decision === "reject" ? FileX2 : FileCheck2),
  },
  // Deep research.
  research_clarify: { icon: MessageCircleQuestion },
  research_plan: { icon: ClipboardList },
  research_note: { icon: NotebookPen },
  research_finish: { icon: ClipboardCheck },
  // Building a workflow (the Automations group): the build, what a step can
  // be and use, the user's own workflows, the draft.
  build_workflow: { icon: Workflow },
  workflow_node_schema: { icon: BookOpen },
  workflow_options: { icon: Boxes },
  workflow_read: { icon: Workflow },
  workflow_open: { icon: Workflow },
  draft_patch: { icon: Pencil },
  draft_finish: { icon: FileCheck2 },
  workflow_finish: { icon: Workflow },
  workflow_test_step: { icon: FlaskConical },
  // The user's schedules, in the same group.
  list_schedules: { icon: CalendarClock },
  create_schedule: { icon: CalendarPlus },
  update_schedule: { icon: CalendarClock },
  delete_schedule: { icon: CalendarX2 },
} satisfies Record<string, ToolPresentation>;

/** Whether this is one of our own agents' tools, with a name and an icon here. */
export const isKnownTool = (name: string): name is keyof typeof TOOL_PRESENTATION =>
  Object.prototype.hasOwnProperty.call(TOOL_PRESENTATION, name);

const presentationOf = (name: string): ToolPresentation | undefined =>
  isKnownTool(name) ? TOOL_PRESENTATION[name] : undefined;

/** The tool's name in people's words; the raw one for a tool that is not ours. */
export const toolLabel = (name: string): string => (isKnownTool(name) ? i18n.t(`common:lib.tools.${name}`) : name);

/** Icon for this tool's step, or undefined to keep the generic one. */
export const toolIcon = (name: string): LucideIcon | undefined => presentationOf(name)?.icon;

/** Icon for one call's step: from its arguments where they decide it (`iconFor`), else the tool's own. */
export const toolIconFor = (name: string, args: Record<string, unknown> | null): LucideIcon | undefined =>
  presentationOf(name)?.iconFor?.(args) ?? toolIcon(name);
