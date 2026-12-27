import { i18n } from "@/shared/lib/i18n";
import type { ClientAction } from "@/features/chat/lib/slashCommands";
import type { ContextCompactionControl } from "@/shared/lib/types";

type CommandActionsCtx = {
  conversationId: string | null;
  compaction: ContextCompactionControl | null;
  handleNewChat: () => void;
  openProfilePanel: (tab?: string) => void;
  /** The current agent's page, on its Memory section (the agents gallery without one). */
  openAgentMemory: () => void;
  handleRenameConversation: (conversationId: string, newTitle: string) => void | Promise<void>;
  /** `/rename` with no text: retitle from the branch ending at this message. */
  handleRetitleConversation: (conversationId: string, leafMessageId: string) => void | Promise<void>;
  /** The tip of the branch on screen (its last saved message), or null before any. */
  branchLeafMessageId: string | null;
  /** The open conversation is itself nested under another. */
  isNested: boolean;
  /** `/btw <question>`: asked in a new conversation nested under this one, from this message on. */
  askAside: (messageId: string, question: string) => void | Promise<void>;
  openFullConversationShareDialog: () => void;
  exportConversationPdf: () => void | Promise<void>;
  notify: (title: string, description?: string) => void;
};

/**
 * The slash-command actions (plan 35): each one calls what its button calls, so
 * a command and a button can never behave differently — `/compact` runs the
 * ring's compaction with the ring's guards, `/share` opens the same dialog.
 *
 * Returns `runAction(name, text)`; `text` is what followed the command
 * (`/rename Quarterly plan`; an empty `/rename` retitles the conversation from
 * the branch on screen). A name outside {@link ClientAction} is ignored —
 * the menu never offers one.
 */
export function createCommandActions(ctx: CommandActionsCtx) {
  const actions: Record<ClientAction, (text: string) => void> = {
    compact: () => {
      const compaction = ctx.compaction;
      if (!compaction) {
        ctx.notify(i18n.t("chat:commands.nothingToCompact"), i18n.t("chat:commands.startFirst"));
      } else if (compaction.disabledReason) {
        ctx.notify(i18n.t("chat:commands.cantCompact"), compaction.disabledReason);
      } else {
        compaction.compact();
      }
    },
    new: () => ctx.handleNewChat(),
    memories: () => ctx.openAgentMemory(),
    skills: () => ctx.openProfilePanel("skills"),
    usage: () => ctx.openProfilePanel("usage"),
    share: () => ctx.openFullConversationShareDialog(),
    export: () => void ctx.exportConversationPdf(),
    btw: (text) => {
      const id = ctx.conversationId;
      if (!id || id.startsWith("shared:") || !ctx.branchLeafMessageId) {
        ctx.notify(i18n.t("chat:commands.nothingToAsk"), i18n.t("chat:commands.sendFirst"));
      } else if (ctx.isNested) {
        ctx.notify(i18n.t("chat:commands.alreadyAside"), i18n.t("chat:commands.alreadyAsideBody"));
      } else if (!text) {
        ctx.notify(i18n.t("chat:commands.writeQuestion"), i18n.t("chat:commands.writeQuestionBody"));
      } else {
        void ctx.askAside(ctx.branchLeafMessageId, text);
      }
    },
    rename: (text) => {
      const id = ctx.conversationId;
      if (!id || id.startsWith("shared:")) {
        ctx.notify(i18n.t("chat:commands.nothingToRename"), i18n.t("chat:commands.openFirst"));
      } else if (!text) {
        if (ctx.branchLeafMessageId) {
          void ctx.handleRetitleConversation(id, ctx.branchLeafMessageId);
        } else {
          ctx.notify(i18n.t("chat:commands.nothingToTitle"), i18n.t("chat:commands.sendFirst"));
        }
      } else {
        void ctx.handleRenameConversation(id, text);
      }
    },
  };

  return (name: string, text: string) => {
    const action = (actions as Record<string, ((text: string) => void) | undefined>)[name];
    action?.(text);
  };
}
