import { Button } from "@/shared/ui/button";
import { useTranslation } from "react-i18next";
import { PlanIcon } from "@/shared/ui/plan-icon";
import { ThumbDownIcon, ThumbUpIcon, ThumbsUpDownIcon } from "@/shared/ui/thumbs-up-down-icon";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/shared/ui/tooltip";
import {
  BookOpen,
  Bot,
  Copy,
  Check,
  Pencil,
  MoreHorizontal,
  RefreshCw,
} from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { motion, useAnimationControls } from "framer-motion";
import type { TargetAndTransition, Transition } from "framer-motion";
import { useEffect, useState } from "react";

// Spring-with-overshoot tap pulse used by Copy / Like / Dislike. Slight bounce
// past 1.0 makes the click feel tactile without being cartoonish.
const TAP_PULSE: TargetAndTransition = { scale: [1, 1.28, 1] };
const TAP_PULSE_TRANSITION: Transition = { duration: 0.36, ease: [0.34, 1.56, 0.64, 1] };
import { LuFlag } from "react-icons/lu";
import { BiGitRepoForked } from "react-icons/bi";
import { HiOutlineUpload } from "react-icons/hi";
import { HiOutlineSpeakerWave } from "react-icons/hi2";
import { BsStopCircleFill } from "react-icons/bs";
import type { LucideIcon } from "lucide-react";
import type { MessageOut } from "@/shared/lib/types";
import { BranchControls } from "./BranchControls";
import { MessageUsage, TruncatedMark } from "./MessageUsage";
import { INTERACTIVE_SURFACE_QUIET } from "@/shared/lib/consts";
import { returnFocusOnlyForKeyboard } from "@/shared/lib/focus-return";
import { RADIX_MOTION } from "@/shared/lib/motion/panels";
import { useRetryAgent } from "@/features/chat/hooks/useRetryAgent";
import { useRunBlockedReason } from "@/features/chat/lib/runBlockContext";
import { useSpeechCapability } from "@/shared/lib/speech-context";

type BranchControlsConfig = {
  parentId: string | null;
  options?: MessageOut[];
  selectionIndex: number;
  onSelectBranch?: (parentId: string | null, branchIndex: number) => void;
};

type BaseActionBarProps = {
  message: MessageOut;
  copiedId: string | null;
  onCopy: (content: string, messageId: string) => void;
  branchControls?: BranchControlsConfig;
};

type AIActionBarProps = BaseActionBarProps & {
  onLike: (message: MessageOut) => void;
  onDislike: (message: MessageOut) => void;
  onReportMessage?: (message: MessageOut) => void;
  onRetryMessage?: (message: MessageOut) => void;
  onForkMessage?: (message: MessageOut) => void;
  onShareMessage?: (message: MessageOut) => void;
  onReadAloud?: (message: MessageOut) => void;
  speakingMessageId?: string | null;
  isStreaming?: boolean;
  readOnly?: boolean;
  agentName?: string;
  AgentIcon?: LucideIcon;
  timestampLabel?: string;
  conversationIsReported?: boolean;
  // Post-run timeline panels: present only once the run is terminal and the
  // plan card / sub-agent panels have collapsed out of the message body.
  onOpenPlan?: () => void;
  onOpenSubagents?: () => void;
  subagentCount?: number;
  // The answer's Sources panel (plan 42): present only when it has sources.
  onOpenSources?: () => void;
  showMessageTokenUsage?: boolean;
};

type UserActionBarProps = BaseActionBarProps & {
  onFlashUserActionBar: (messageId: string) => void;
  onRequestEdit?: (message: MessageOut) => void;
  className?: string;
};

const CopyButton = ({
  copiedId,
  messageId,
  onClick,
  onAfterCopy,
}: {
  copiedId: string | null;
  messageId: string;
  onClick: () => void;
  onAfterCopy?: () => void;
}) => {
  const { t } = useTranslation("chat");
  const pulse = useAnimationControls();
  const handleClick = () => {
    onClick();
    onAfterCopy?.();
    pulse.start(TAP_PULSE, TAP_PULSE_TRANSITION);
  };

  return (
    <Tooltip delayDuration={0}>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="
            h-8 w-8 [--touch-hit-w:34px] text-muted-foreground
            hover:bg-[hsl(var(--hover-surface))] hover:text-muted-foreground
            active:bg-[hsl(var(--hover-surface-strong))] active:text-muted-foreground
            focus-visible:bg-[hsl(var(--hover-surface-strong))] focus-visible:text-muted-foreground focus:outline-none
            focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-0 transition-colors
          "
          onMouseDown={(event) => event.preventDefault()}
          onClick={handleClick}
          aria-label={copiedId === messageId ? t("actions.copied") : t("actions.copy")}
        >
          <motion.span animate={pulse} className="relative inline-block h-4 w-4">
            <Copy
              className={`absolute inset-0 h-4 w-4 transition-all duration-200 ${
                copiedId === messageId ? "opacity-0 scale-75" : "opacity-100 scale-100"
              }`}
            />
            <Check
              className={`absolute inset-0 h-4 w-4 transition-all duration-200 ${
                copiedId === messageId ? "opacity-100 scale-100" : "opacity-0 scale-75"
              }`}
            />
          </motion.span>
        </Button>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="center"
        className="!opacity-100 bg-background text-foreground border border-border shadow-card px-2 py-1 rounded-md"
      >
        <p>{t("actions.copy")}</p>
      </TooltipContent>
    </Tooltip>
  );
};

const moreMenuItemClass =
  "flex cursor-pointer select-none items-center gap-2 rounded-md px-2.5 py-2 text-sm text-foreground outline-none transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] data-[highlighted]:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45";
const CLOSE_AI_ACTION_MENUS_EVENT = "magenticx:close-ai-action-menus";

const FEEDBACK_OPTIONS = [
  { value: true, labelKey: "actions.goodResponse", Icon: ThumbUpIcon },
  { value: false, labelKey: "actions.badResponse", Icon: ThumbDownIcon },
] as const;

/**
 * One Feedback button for an answer: the combined thumbs icon opens a small
 * menu with Good response / Bad response. Once rated, the button shows the
 * chosen thumb in the accent colour; picking the chosen option again clears the rating
 * (onLike / onDislike toggle, as the two separate buttons did).
 */
const FeedbackButton = ({
  message,
  onLike,
  onDislike,
}: {
  message: MessageOut;
  onLike: (message: MessageOut) => void;
  onDislike: (message: MessageOut) => void;
}) => {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const pulse = useAnimationControls();
  const rating = message.liked;
  const rated = rating === true || rating === false;

  useEffect(() => {
    if (!open) return;
    const handleCloseMenus = () => setOpen(false);
    window.addEventListener(CLOSE_AI_ACTION_MENUS_EVENT, handleCloseMenus);
    return () => window.removeEventListener(CLOSE_AI_ACTION_MENUS_EVENT, handleCloseMenus);
  }, [open]);

  const choose = (value: boolean) => {
    if (value) onLike(message);
    else onDislike(message);
    pulse.start(TAP_PULSE, TAP_PULSE_TRANSITION);
  };

  const label =
    rating === true
      ? t("actions.feedbackGood")
      : rating === false
        ? t("actions.feedbackBad")
        : t("actions.feedback");

  return (
    <DropdownMenu.Root modal={false} open={open} onOpenChange={setOpen}>
      <Tooltip delayDuration={0}>
        <TooltipTrigger asChild>
          <DropdownMenu.Trigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className={`h-8 w-8 [--touch-hit-w:34px] ${INTERACTIVE_SURFACE_QUIET} focus-visible:bg-[hsl(var(--hover-surface-strong))] data-[state=open]:bg-[hsl(var(--hover-surface-strong))] ${
                rated ? "text-[#de8bff] hover:!text-[#de8bff]" : "text-muted-foreground hover:!text-muted-foreground"
              }`}
              onMouseDown={(event) => event.preventDefault()}
              aria-label={label}
            >
              <motion.span animate={pulse} className="inline-flex">
                {rating === true ? (
                  <ThumbUpIcon />
                ) : rating === false ? (
                  <ThumbDownIcon />
                ) : (
                  // The Button forces svgs to 16px; this pair is drawn to read as 16px at 19px tall.
                  <ThumbsUpDownIcon className="!h-[19px] !w-[18px]" />
                )}
              </motion.span>
            </Button>
          </DropdownMenu.Trigger>
        </TooltipTrigger>
        <TooltipContent
          side="bottom"
          align="center"
          className="!opacity-100 bg-background text-foreground border border-border shadow-card px-2 py-1 rounded-md"
        >
          <p>{t("actions.feedback")}</p>
        </TooltipContent>
      </Tooltip>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          side="bottom"
          onCloseAutoFocus={returnFocusOnlyForKeyboard}
          sideOffset={6}
          collisionPadding={10}
          className={`z-[70] min-w-[11rem] rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg origin-[--radix-dropdown-menu-content-transform-origin] ${RADIX_MOTION.popover}`}
        >
          {FEEDBACK_OPTIONS.map(({ value, labelKey, Icon }) => {
            const optionLabel = t(labelKey);
            const active = rating === value;
            return (
              <DropdownMenu.CheckboxItem
                key={labelKey}
                checked={active}
                className={moreMenuItemClass}
                onSelect={() => choose(value)}
              >
                <Icon className={active ? "text-[#de8bff]" : undefined} />
                <span className="flex-1">{optionLabel}</span>
                <DropdownMenu.ItemIndicator>
                  <Check className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.CheckboxItem>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
};

export const AIActionBar = ({
  message,
  copiedId,
  onCopy,
  onLike,
  onDislike,
  onReportMessage,
  onRetryMessage,
  onForkMessage,
  onShareMessage,
  onReadAloud,
  speakingMessageId,
  isStreaming,
  readOnly = false,
  branchControls,
  agentName,
  AgentIcon,
  timestampLabel,
  conversationIsReported = false,
  onOpenPlan,
  onOpenSubagents,
  subagentCount = 0,
  onOpenSources,
  showMessageTokenUsage = false,
}: AIActionBarProps) => {
  const { t } = useTranslation("chat");
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const isSpeaking = speakingMessageId === message.id;
  // Read-aloud needs OpenAI turned on (plan 47 §3.6); stopping one that plays always works.
  const speech = useSpeechCapability();
  const readAloudOff = !isSpeaking && !speech.available;
  // A retry runs on the header picker's agent: name it when that is not the
  // agent that wrote this answer.
  const retryAgent = useRetryAgent(message);
  // An agent its providers can't run (plan 47) can't take a retry either: the
  // button stays hoverable (aria-disabled) and says what to do instead.
  const runBlockedReason = useRunBlockedReason();
  const retryLabel = runBlockedReason
    ? runBlockedReason
    : retryAgent
      ? t("actions.retryWith", { name: retryAgent.name })
      : t("actions.retry");
  const usageVisible =
    showMessageTokenUsage &&
    (typeof message.inputTokens === "number" || typeof message.outputTokens === "number");

  useEffect(() => {
    if (!moreMenuOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMoreMenuOpen(false);
      }
    };
    const handleCloseMenus = () => setMoreMenuOpen(false);

    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener(CLOSE_AI_ACTION_MENUS_EVENT, handleCloseMenus);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener(CLOSE_AI_ACTION_MENUS_EVENT, handleCloseMenus);
    };
  }, [moreMenuOpen]);

  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      {(timestampLabel || agentName || usageVisible || (message.truncatedCalls ?? 0) > 0) && (
        <div className="flex items-center gap-2 text-xs md:text-sm text-muted-foreground">
          {timestampLabel ? <span>{timestampLabel}</span> : null}
          {agentName ? (
            <span className="flex items-center gap-1">
              {AgentIcon ? <AgentIcon className="h-4 w-4" /> : null}
              <span>{agentName}</span>
            </span>
          ) : null}
          {usageVisible ? <MessageUsage message={message} /> : <TruncatedMark message={message} />}
        </div>
      )}
      <div className="flex items-center gap-0.5">
        <div className="mt-1">
          <CopyButton
            copiedId={copiedId}
            messageId={message.id}
            onClick={() => onCopy(message.content ?? "", message.id)}
          />
        </div>

        {!readOnly && (
          <div className="mt-1">
            <FeedbackButton message={message} onLike={onLike} onDislike={onDislike} />
          </div>
        )}

        {!readOnly && (
          <div className="mt-1">
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={`
                  h-8 w-8 [--touch-hit-w:34px]
                  hover:bg-[hsl(var(--hover-surface))]
                  active:bg-[hsl(var(--hover-surface-strong))]
                  focus-visible:bg-[hsl(var(--hover-surface-strong))] focus:outline-none
                  focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-0 transition-colors
                  ${readAloudOff ? "cursor-not-allowed opacity-50" : ""}
                  ${isSpeaking
                    ? "text-[#de8bff] hover:text-[#de8bff] active:text-[#de8bff] focus-visible:text-[#de8bff]"
                    : "text-muted-foreground hover:text-muted-foreground active:text-muted-foreground focus-visible:text-muted-foreground"}
                `}
                  onMouseDown={(event) => event.preventDefault()}
                  // Unavailable stays hoverable (aria-disabled), so its tooltip can say why.
                  onClick={readAloudOff ? undefined : () => onReadAloud?.(message)}
                  disabled={!onReadAloud || isStreaming}
                  aria-disabled={readAloudOff || undefined}
                  aria-label={
                    isSpeaking
                      ? t("actions.stopReading")
                      : readAloudOff
                        ? t("actions.readAloudOff", { reason: speech.reason })
                        : t("actions.readAloud")
                  }
                >
                  {isSpeaking ? (
                    // A solid disc reads heavier than the outline icons: 14px matches their 16px.
                    <BsStopCircleFill className="!size-3.5" />
                  ) : (
                    // Its 1.5px strokes read light beside lucide's 2px ones: 18px evens them out.
                    <HiOutlineSpeakerWave className="!size-[18px]" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                align="center"
                className="!opacity-100 bg-background text-foreground border border-border shadow-card px-2 py-1 rounded-md"
              >
                <p>{isSpeaking ? t("actions.stopReading") : readAloudOff ? speech.reason : t("actions.readAloud")}</p>
              </TooltipContent>
            </Tooltip>
          </div>
        )}

        {!readOnly && (
          <div className="mt-1">
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="
                  h-8 w-8 [--touch-hit-w:34px] text-muted-foreground
                  hover:bg-[hsl(var(--hover-surface))] hover:text-muted-foreground
                  active:bg-[hsl(var(--hover-surface-strong))] active:text-muted-foreground
                  focus-visible:bg-[hsl(var(--hover-surface-strong))] focus-visible:text-muted-foreground focus:outline-none
                  focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-0 transition-colors
                  data-[unavailable=true]:cursor-not-allowed data-[unavailable=true]:opacity-40
                "
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (runBlockedReason) return;
                    onRetryMessage?.(message);
                  }}
                  disabled={!onRetryMessage || isStreaming}
                  aria-disabled={runBlockedReason ? true : undefined}
                  data-unavailable={runBlockedReason ? "true" : undefined}
                  aria-label={runBlockedReason ? t("actions.retryBlocked", { reason: runBlockedReason }) : retryLabel}
                >
                  <RefreshCw className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                align="center"
                className="!opacity-100 bg-background text-foreground border border-border shadow-card px-2 py-1 rounded-md"
              >
                <p>{retryLabel}</p>
              </TooltipContent>
            </Tooltip>
          </div>
        )}

        {!readOnly && (
          <div className="mt-1">
            {/* Not modal: Sources (and Report) open a panel from this menu. A modal
                menu's page lock (pointer-events: none on <body>) was left behind
                when the panel closed, and most of the page (the sidebar) took no clicks. */}
            <DropdownMenu.Root modal={false} open={moreMenuOpen} onOpenChange={setMoreMenuOpen}>
              <Tooltip delayDuration={0}>
                <TooltipTrigger asChild>
                  <DropdownMenu.Trigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="
                      h-8 w-8 [--touch-hit-w:34px] text-muted-foreground
                      hover:bg-[hsl(var(--hover-surface))] hover:text-muted-foreground
                      active:bg-[hsl(var(--hover-surface-strong))] active:text-muted-foreground
                      focus-visible:bg-[hsl(var(--hover-surface-strong))] focus-visible:text-muted-foreground focus:outline-none
                      focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-0 transition-colors
                      data-[state=open]:bg-[hsl(var(--hover-surface-strong))]
                    "
                      onMouseDown={(event) => event.preventDefault()}
                      aria-label={t("actions.more")}
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </Button>
                  </DropdownMenu.Trigger>
                </TooltipTrigger>
                <TooltipContent
                  side="bottom"
                  align="center"
                  className="!opacity-100 bg-background text-foreground border border-border shadow-card px-2 py-1 rounded-md"
                >
                  <p>{t("actions.moreShort")}</p>
                </TooltipContent>
              </Tooltip>

              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="start"
                  side="top"
                  onCloseAutoFocus={returnFocusOnlyForKeyboard}
                  sideOffset={8}
                  collisionPadding={10}
                  className={`z-[70] min-w-[12rem] rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg origin-[--radix-dropdown-menu-content-transform-origin] ${RADIX_MOTION.popover}`}
                >
                  <DropdownMenu.Item
                    className={moreMenuItemClass}
                    disabled={!onShareMessage || isStreaming}
                    onSelect={() => onShareMessage?.(message)}
                  >
                    <HiOutlineUpload className="h-4 w-4" />
                    <span>{t("actions.share")}</span>
                  </DropdownMenu.Item>

                  <DropdownMenu.Item
                    className={moreMenuItemClass}
                    // An answer stopped before it wrote anything has nothing to
                    // fork from; the bridge refuses it (400), so don't offer it.
                    disabled={!onForkMessage || isStreaming || !(message.content?.trim() || message.attachments?.length)}
                    onSelect={() => onForkMessage?.(message)}
                  >
                    <BiGitRepoForked className="h-4 w-4" />
                    <span>{t("actions.fork")}</span>
                  </DropdownMenu.Item>

                  {onOpenSources ? (
                    <DropdownMenu.Item className={moreMenuItemClass} onSelect={onOpenSources}>
                      <BookOpen className="h-4 w-4" aria-hidden="true" />
                      <span>{t("actions.sources")}</span>
                    </DropdownMenu.Item>
                  ) : null}

                  {!conversationIsReported && onReportMessage && (
                    <>
                      <DropdownMenu.Separator className="my-1 h-px bg-border/60" />
                      <DropdownMenu.Item
                        className={moreMenuItemClass}
                        onSelect={() => onReportMessage(message)}
                      >
                        <LuFlag className="h-4 w-4" />
                        <span>{t("actions.report")}</span>
                      </DropdownMenu.Item>
                    </>
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        )}

        {onOpenPlan && (
          <div className="mt-1">
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="
                  h-8 w-8 [--touch-hit-w:34px] text-muted-foreground
                  hover:bg-[hsl(var(--hover-surface))] hover:text-muted-foreground
                  active:bg-[hsl(var(--hover-surface-strong))] active:text-muted-foreground
                  focus-visible:bg-[hsl(var(--hover-surface-strong))] focus-visible:text-muted-foreground focus:outline-none
                  focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-0 transition-colors
                "
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={onOpenPlan}
                  aria-label={t("actions.openPlan")}
                >
                  <PlanIcon className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                align="center"
                className="!opacity-100 bg-background text-foreground border border-border shadow-card px-2 py-1 rounded-md"
              >
                <p>{t("actions.plan")}</p>
              </TooltipContent>
            </Tooltip>
          </div>
        )}

        {onOpenSubagents && (
          <div className="mt-1">
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="
                  h-8 w-8 [--touch-hit-w:34px] text-muted-foreground
                  hover:bg-[hsl(var(--hover-surface))] hover:text-muted-foreground
                  active:bg-[hsl(var(--hover-surface-strong))] active:text-muted-foreground
                  focus-visible:bg-[hsl(var(--hover-surface-strong))] focus-visible:text-muted-foreground focus:outline-none
                  focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-0 transition-colors
                "
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={onOpenSubagents}
                  aria-label={t("actions.openSubagents", { count: subagentCount })}
                >
                  <Bot className="h-4 w-4" />
                  {subagentCount > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-0.5 text-[10px] font-semibold leading-none text-primary-foreground">
                      {subagentCount > 9 ? "9+" : subagentCount}
                    </span>
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                align="center"
                className="!opacity-100 bg-background text-foreground border border-border shadow-card px-2 py-1 rounded-md"
              >
                <p>{t("actions.subagents")}</p>
              </TooltipContent>
            </Tooltip>
          </div>
        )}

        <BranchControls
          parentId={branchControls?.parentId ?? null}
          options={branchControls?.options}
          selectionIndex={branchControls?.selectionIndex ?? 0}
          role="assistant"
          onSelectBranch={branchControls?.onSelectBranch}
        />
      </div>
    </div>
  );
};

export const UserActionBar = ({
  message,
  copiedId,
  onCopy,
  onFlashUserActionBar,
  onRequestEdit,
  branchControls,
  className,
}: UserActionBarProps) => {
  const { t } = useTranslation("chat");
  const editPulse = useAnimationControls();
  return (
    <div className={`flex w-full justify-end ${className ?? ""}`}>
      <div className="flex items-center gap-2">
        <BranchControls
          parentId={branchControls?.parentId ?? null}
          options={branchControls?.options}
          selectionIndex={branchControls?.selectionIndex ?? 0}
          role="user"
          onSelectBranch={branchControls?.onSelectBranch}
        />
        <div className="flex items-center gap-0.5">
          <CopyButton
            copiedId={copiedId}
            messageId={message.id}
            onClick={() => onCopy(message.content ?? "", message.id)}
            onAfterCopy={() => onFlashUserActionBar(message.id)}
          />

          {onRequestEdit && (
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="
                  h-8 w-8 [--touch-hit-w:34px] text-muted-foreground
                  hover:bg-[hsl(var(--hover-surface))] hover:text-muted-foreground
                  active:bg-[hsl(var(--hover-surface-strong))] active:text-muted-foreground
                  focus-visible:bg-[hsl(var(--hover-surface-strong))] focus-visible:text-muted-foreground focus:outline-none
                  focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-0 transition-colors
                "
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    onRequestEdit(message);
                    editPulse.start(TAP_PULSE, TAP_PULSE_TRANSITION);
                  }}
                  aria-label={t("actions.edit")}
                >
                  <motion.span animate={editPulse} className="inline-flex">
                    <Pencil className="h-4 w-4" />
                  </motion.span>
                </Button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                align="center"
                className="!opacity-100 bg-background text-foreground border border-border shadow-card px-2 py-1 rounded-md"
              >
                <p>{t("actions.editShort")}</p>
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  );
};
