import * as React from "react";
import { GitCommitHorizontal, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LucideIcon } from "lucide-react";
import { HiArrowUp } from "react-icons/hi";
import { FaStop } from "react-icons/fa6";

import type { MessageOut, ProviderBlockCopy } from "@/shared/lib/types";
import { ChatMessage } from "@/features/chat/components/ChatMessage";
import { AiTransitionIndicator } from "@/features/chat/components/AiTransitionIndicator";
import { HitlInputTakeover } from "@/features/chat/components/HitlInputTakeover";
import { AskUserTakeover } from "@/features/chat/components/AskUserTakeover";
import { ChatDisclaimer } from "@/features/chat/components/ChatDisclaimer";
import { GreetingPet } from "@/features/chat/components/GreetingPet";
import type { AttachmentLike } from "@/features/chat/components/message_parts/MessageAttachments";
import { isAskUserInterrupt } from "@/features/inference";
import { useMcpToolOrigins } from "@/features/chat/hooks/useMcpToolOrigins";
import { approvalResumeFields } from "@/features/chat/lib/approvalActions";
import { McpToolOriginContext } from "@/features/chat/lib/mcpToolOriginContext";
import type { AgentTrial } from "@/features/agents/hooks/useAgentTrial";
import { ProviderBlockBanner } from "@/shared/ui/provider-block-banner";
import StarBorder from "@/shared/ui/react_bits/star_border";
import { Textarea } from "@/shared/ui/textarea";
import { SidePanel } from "./SidePanel";

const COPIED_MS = 1200;
// The composer's textarea grows with its text between these (as the main chat's).
const MIN_TEXTAREA_HEIGHT = 48;
const MAX_TEXTAREA_HEIGHT = 200;
const noop = () => undefined;
const isImage = (attachment: AttachmentLike): boolean => {
  if (typeof attachment !== "object" || attachment === null) return false;
  const record = attachment as { mime?: unknown; mime_type?: unknown; contentType?: unknown };
  return String(record.mime ?? record.mime_type ?? record.contentType ?? "").startsWith("image/");
};

/**
 * "Try it" (plan 40): a chat beside the canvas with the agent as the builder
 * holds it now — uncommitted. Every message runs the latest draft, and a
 * "Draft changed" line marks the turns where the draft differed from the turn
 * before. It is drawn like the main chat page: the agent's name as the
 * header, the greeting pet with "Try {name}" over a centred composer while it
 * is empty, then the transcript in the main chat's own message rendering
 * (`ChatMessage`, the live timeline, the thinking orb) over a pinned composer.
 * Approvals and questions take over the composer as they do there. The
 * composer is plain text: no attachments, voice or slash commands.
 *
 * The run itself lives in `useAgentTrial`, owned by the builder, so closing
 * the panel keeps the chat; New test or leaving the builder discards it.
 */
export function TryItPanel({
  open,
  onOpenChange,
  trial,
  existing,
  agentName,
  description,
  AgentIcon,
  note,
  block = null,
  onOpenProviders,
  onChooseModel,
  onSend,
  onStop,
  onReset,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trial: AgentTrial;
  /** A saved agent: the trial uses its real memory. */
  existing: boolean;
  agentName: string;
  /** The draft's description, under the empty chat's headline. */
  description?: string;
  AgentIcon: LucideIcon;
  /** Why the last message did not go (a builder issue, the server's refusal). */
  note: string | null;
  /**
   * A provider the draft's models need is off or its key was rejected (plan
   * 47): the banner with its two ways out, and Send disabled.
   */
  block?: ProviderBlockCopy | null;
  onOpenProviders?: () => void;
  /** Take the user to the draft's model field. */
  onChooseModel?: () => void;
  /** Resolves true when the message went; the composer then clears. */
  onSend: (text: string) => Promise<boolean>;
  onStop: () => void;
  onReset: () => void;
}) {
  const { t } = useTranslation("agents");
  const [text, setText] = React.useState("");
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [expandedThinking, setExpandedThinking] = React.useState<Record<string, boolean>>({});
  const endRef = React.useRef<HTMLDivElement>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const headlineRef = React.useRef<HTMLDivElement>(null);
  const composerRef = React.useRef<HTMLDivElement>(null);
  const { messages, run, active, sending, pendingInterrupts } = trial;
  const busy = sending || active;
  const streamingId = active ? (run?.assistantMessageId ?? null) : null;
  const interrupt = pendingInterrupts[0] ?? null;
  const agent = React.useMemo(() => ({ name: agentName, Icon: AgentIcon }), [agentName, AgentIcon]);

  // Keep the newest of the conversation in view as it grows.
  const timeline = run?.timeline;
  React.useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [messages, timeline, open]);

  // The textarea grows with its text up to its cap, then scrolls.
  React.useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    const next = Math.min(textarea.scrollHeight, MAX_TEXTAREA_HEIGHT);
    textarea.style.height = `${Math.max(next, MIN_TEXTAREA_HEIGHT)}px`;
  }, [text, messages.length]);

  // The first message moves the composer from the empty state to the footer,
  // a new textarea: when focus fell to the page with the old one, it follows.
  const empty = messages.length === 0;
  React.useEffect(() => {
    if (empty) return;
    const active = document.activeElement;
    if (!active || active === document.body) textareaRef.current?.focus({ preventScroll: true });
  }, [empty]);

  const submit = async () => {
    const message = text.trim();
    if (!message || busy || block) return;
    if (await onSend(message)) setText("");
  };
  const hasText = Boolean(text.trim());
  const sendUnavailable = !hasText || busy || Boolean(block);
  const stopping = run?.status === "cancelling";

  // The MCP server behind a gated tool, for the approval card's tile.
  const mcpToolOrigin = useMcpToolOrigins();

  const copy = (content: string, messageId: string) => {
    void navigator.clipboard?.writeText(content);
    setCopiedId(messageId);
    window.setTimeout(() => setCopiedId(null), COPIED_MS);
  };

  const download = (attachment: AttachmentLike, message: MessageOut) => {
    if (typeof attachment !== "object" || attachment === null) return;
    void trial.download(attachment as { blobId?: string; name?: string }, message).catch(noop);
  };

  const takeover = !interrupt || !run ? null : isAskUserInterrupt(interrupt.content) ? (
    <AskUserTakeover
      key={interrupt.id}
      interrupt={{ interruptId: interrupt.id, threadId: interrupt.threadId, content: interrupt.content }}
      agentName={agentName}
      onResolve={(resolution) =>
        trial.resume({ interruptId: interrupt.id, threadId: interrupt.threadId, ...resolution })
      }
    />
  ) : (
    <HitlInputTakeover
      key={interrupt.id}
      interrupt={{ interruptId: interrupt.id, threadId: interrupt.threadId, content: interrupt.content }}
      pendingCount={pendingInterrupts.length}
      originOf={mcpToolOrigin}
      onResolve={(decisions) =>
        trial.resume({
          interruptId: interrupt.id,
          threadId: interrupt.threadId,
          ...approvalResumeFields(decisions),
        })
      }
    />
  );

  const notices = (
    <>
      {block && onOpenProviders ? (
        <ProviderBlockBanner
          block={block}
          onOpenProviders={onOpenProviders}
          onChooseModel={onChooseModel}
        />
      ) : null}
      {note && !block ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {note}
        </p>
      ) : null}
    </>
  );

  // The main chat's floating composer (ChatInputBar): markup copied, cut down
  // to the textarea and the star-bordered send, which turns Stop during a run.
  const composerCard = (
    <div className="composer-shell z-20" data-busy={active}>
      <div aria-hidden className="composer-glow" />
      <div aria-hidden className="composer-ring" />
      <div ref={composerRef} className="composer-surface px-3 pb-1 pt-3">
        <Textarea
          ref={textareaRef}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
          rows={1}
          placeholder={t("tryIt.placeholder", { name: agentName })}
          aria-label={t("tryIt.messageLabel")}
          className="min-h-[48px] w-full resize-none overflow-y-auto border-0 bg-transparent px-4 py-3 text-base text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-0 focus-visible:ring-0 focus-visible:ring-offset-0"
          style={{ height: "auto", maxHeight: MAX_TEXTAREA_HEIGHT }}
        />
        <div className="flex items-center justify-end pb-2 pr-1">
          <StarBorder
            as="button"
            type="button"
            innerClassName="w-11 h-11"
            className="shadow-elegant transition-smooth hover:opacity-90 active:scale-110 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:active:scale-100"
            color="hsl(var(--primary))"
            thickness={2}
            aria-label={active ? t("tryIt.stop") : t("tryIt.send")}
            aria-disabled={(active ? stopping : sendUnavailable) || undefined}
            onClick={() => {
              if (active) {
                if (!stopping) onStop();
                return;
              }
              if (sendUnavailable) return;
              void submit();
              textareaRef.current?.focus();
            }}
          >
            {active ? <FaStop size={18} /> : <HiArrowUp size={18} />}
          </StarBorder>
        </div>
      </div>
    </div>
  );

  const disclaimer = <ChatDisclaimer className="px-0">{t("tryIt.runsDraft")}</ChatDisclaimer>;

  return (
    <McpToolOriginContext.Provider value={mcpToolOrigin}>
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      wide
      title={t("tryIt.title")}
      description={existing ? t("tryIt.runsDraftMemory") : t("tryIt.runsDraft")}
      header={
        <>
          <span className="min-w-0 truncate px-2 text-lg font-medium text-foreground">{agentName}</span>
          <span className="flex-shrink-0 rounded-full border border-border/70 px-2 py-px text-[11px] font-medium text-muted-foreground">
            {t("tryIt.draft")}
          </span>
        </>
      }
      actions={
        <button
          type="button"
          onClick={onReset}
          disabled={!messages.length && !busy}
          aria-label={t("tryIt.newTest")}
          className="relative inline-flex h-9 items-center gap-2 rounded-lg px-2.5 text-[14px] font-medium text-foreground transition-colors after:absolute after:-inset-1 hover:bg-[hsl(var(--hover-surface))] focus-ring disabled:pointer-events-none disabled:opacity-50"
        >
          <RotateCcw className="h-4 w-4" aria-hidden />
          <span className="max-md:hidden">{t("tryIt.newTest")}</span>
        </button>
      }
      bodyClassName="px-0 py-0"
      footerClassName="border-t-0 px-4 pb-0 pt-0"
      footer={
        empty ? (
          disclaimer
        ) : (
          <>
            <div className="space-y-2">
              {notices}
              {takeover ?? composerCard}
            </div>
            {disclaimer}
          </>
        )
      }
    >
      {empty ? (
        <div className="flex min-h-full flex-col justify-center px-5 pb-6 pt-2">
          <div className="text-center">
            <GreetingPet
              busy={false}
              typing={hasText}
              headlineRef={headlineRef}
              composerRef={composerRef}
              className="mx-auto -mb-1 size-28 [@media(max-height:560px)]:hidden"
            />
            <div ref={headlineRef} className="flex h-[4rem] flex-col justify-center">
              <h2 className="mb-2 text-2xl font-bold">{t("tryIt.headline", { name: agentName })}</h2>
            </div>
            {description ? (
              <p className="mx-auto max-w-sm text-base text-muted-foreground">{description}</p>
            ) : null}
          </div>
          <div className="mt-6 space-y-2">
            {notices}
            {composerCard}
          </div>
        </div>
      ) : (
        <div className="space-y-6 px-5 pb-6 pt-4" aria-live="polite">
          {messages.map((message) => (
            <div key={message.id} data-message-id={message.id} className="space-y-2 empty:hidden">
              {trial.draftChangedBefore.has(message.id) ? <DraftChangedDivider /> : null}
              <ChatMessage
                message={message}
                isEditing={false}
                AgentIcon={AgentIcon}
                resolveMessageAgent={() => agent}
                copiedId={copiedId}
                onCopy={copy}
                onLike={noop}
                onDislike={noop}
                readOnly
                isStreaming={active}
                onFlashUserActionBar={noop}
                userActionVisibilityClass="transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/message:opacity-100"
                thinkingState={null}
                expandedThinking={expandedThinking}
                onToggleThinking={(key, next) =>
                  setExpandedThinking((prev) => ({ ...prev, [key]: next ?? !prev[key] }))
                }
                streamingMessageId={streamingId}
                liveTimeline={streamingId === message.id ? (run?.timeline ?? null) : null}
                isImageFile={isImage}
                onDownloadAttachment={download}
                onLoadAttachment={(attachment, message) => trial.load(attachment as { blobId?: string }, message)}
                onPreviewAttachment={download}
                onImageClick={noop}
                branchData={{ parentId: message.parentMessageId ?? null, selectionIndex: 0 }}
              />
            </div>
          ))}
          <AiTransitionIndicator visible={trial.awaitingSignal} />
        </div>
      )}
      {empty ? null : <div ref={endRef} />}
    </SidePanel>
    </McpToolOriginContext.Provider>
  );
}

function DraftChangedDivider() {
  const { t } = useTranslation("agents");
  return (
    <div className="flex items-center gap-3 py-1 text-xs text-muted-foreground">
      <span className="h-px flex-1 bg-border/60" aria-hidden />
      <span className="inline-flex items-center gap-1.5">
        <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden />
        {t("tryIt.draftChanged")}
      </span>
      <span className="h-px flex-1 bg-border/60" aria-hidden />
    </div>
  );
}
