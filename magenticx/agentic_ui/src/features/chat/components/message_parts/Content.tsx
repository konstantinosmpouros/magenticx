import { useTranslation } from "react-i18next";
import { memo, useMemo, useRef } from "react";
import { motion } from "framer-motion";
import { Response } from "@/shared/ui/ai-elements/response";
import { Textarea } from "@/shared/ui/textarea";
import type { ContentBlock, MessageOut } from "@/shared/lib/types";
import { normalizeBulletMarkdown } from "@/shared/lib/utils";
import { MessageImagesProvider } from "./MessageImagesProvider";
import { useRunBlockedReason } from "@/features/chat/lib/runBlockContext";
import { splitQuote, textUnderQuote, withQuote } from "@/shared/lib/quote";
import { PageAskQuote } from "./PageAskQuote";
import { QuotedPassage } from "./QuotedPassage";

// ContentBlockView — a timeline content block rendered as markdown. `streaming`
// while it is the live run's last block, i.e. text may still be arriving in it.
// Always an agent's text, so its `[src:…]` markers render as citation pills.
// `message` is the answer the block belongs to (absent where a timeline is
// drawn without one: a sub-agent's or a task's transcript): its remote images
// are saved on it (MessageImagesProvider). `answerStreaming` is that answer
// being live, not just this block.
export const ContentBlockView = memo(
  ({
    block,
    streaming = false,
    message,
    answerStreaming = false,
  }: {
    block: ContentBlock;
    streaming?: boolean;
    message?: MessageOut;
    answerStreaming?: boolean;
  }) => {
    const normalized = normalizeBulletMarkdown(block.text);
    if (!normalized.trim()) return null;
    return (
      <MessageImagesProvider message={message} streaming={answerStreaming}>
        <Response streaming={streaming} citations>
          {normalized}
        </Response>
      </MessageImagesProvider>
    );
  },
);
ContentBlockView.displayName = "ContentBlockView";

type MessageContentProps = {
  message: MessageOut;
  isEditing: boolean;
  editingDraft?: string;
  editingBusy?: boolean;
  onChangeEditDraft?: (value: string) => void;
  onCancelEdit?: () => void;
  onSubmitEdit?: () => void;
};

/**
 * The slash command a user message ran (plan 35), shown highlighted in front of
 * its text, as inline code (which the message renderer draws as a highlight).
 * The command travels in `message.command`, never in the text, so this is the
 * only place it appears in the bubble.
 */
function markCommand(content: string, name: string | null): string {
  if (!name) return content;
  return `\`/${name}\` ${content}`.trimEnd();
}

export function MessageContent({
  message,
  isEditing,
  editingDraft,
  editingBusy,
  onChangeEditDraft,
  onCancelEdit,
  onSubmitEdit,
}: MessageContentProps) {
  // The part of a live page the words are about; an edit keeps it.
  const pageAsk = message.sender === "user" ? message.pageAsk : null;
  const commandName = message.sender === "user" ? (message.command?.name ?? null) : null;
  // Sending an edit starts a run: with the agent blocked by its providers
  // (plan 47) Enter keeps the edit open instead; the Send button says why.
  const { t } = useTranslation("chat");
  const runBlockedReason = useRunBlockedReason();
  const editorRef = useRef<HTMLTextAreaElement>(null);
  // A part of an answer the user asked about stands over their question, marked as a quote.
  const { quote, text } = useMemo(
    () =>
      message.sender === "user"
        ? splitQuote(message.content ?? "")
        : { quote: null, text: message.content ?? "" },
    [message.content, message.sender],
  );
  const normalizedContent = useMemo(
    () => markCommand(normalizeBulletMarkdown(text), commandName),
    [text, commandName],
  );

  if (isEditing) {
    // The quote stays a quote while its question is edited, and can be taken away.
    const draft = editingDraft ?? "";
    const underQuote = textUnderQuote(draft, quote);
    const keptQuote = underQuote === null ? null : quote;
    return (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.2, delay: 0.08, ease: "easeOut" }}
      >
        {pageAsk ? <PageAskQuote ask={pageAsk} className="mb-1.5 px-1" /> : null}
        {keptQuote ? (
          <QuotedPassage
            text={keptQuote}
            className="mb-1.5 px-1"
            onRemove={() => {
              onChangeEditDraft?.(underQuote ?? "");
              editorRef.current?.focus();
            }}
          />
        ) : null}
        <Textarea
          ref={editorRef}
          value={underQuote ?? draft}
          onChange={(event) => onChangeEditDraft?.(withQuote(keptQuote, event.target.value))}
          onKeyDown={(event) => {
            // A key that confirms an IME composition is not a send.
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              onCancelEdit?.();
              return;
            }

            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              if (runBlockedReason) return;
              onSubmitEdit?.();
            }
          }}
          // The caret goes to the end of the text, where an edit usually starts.
          onFocus={(event) => {
            const end = event.currentTarget.value.length;
            event.currentTarget.setSelectionRange(end, end);
          }}
          disabled={editingBusy}
          autoFocus
          aria-label={t("editMessage")}
          // field-sizing grows the box with its text, up to half the screen.
          className="w-full min-h-[2.5rem] max-h-[50vh] resize-none overflow-y-auto bg-transparent px-1 py-0.5 text-base leading-relaxed md:text-sm text-inherit [field-sizing:content] border-none shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:border-none focus-visible:outline-none"
        />
      </motion.div>
    );
  }

  const trimmed = normalizedContent.trim();

  if (!trimmed && !quote && !pageAsk) {
    return null;
  }

  // An agent's stored reply may cite sources; a person's message is shown as typed.
  return (
    <>
      {pageAsk ? <PageAskQuote ask={pageAsk} className="mb-2.5" /> : null}
      {quote ? <QuotedPassage text={quote} className="mb-2.5" /> : null}
      {trimmed ? <Response citations={message.sender === "ai"}>{normalizedContent}</Response> : null}
    </>
  );
}
