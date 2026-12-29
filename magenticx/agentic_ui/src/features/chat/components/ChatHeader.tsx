import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { Archive, BookmarkPlus, ChevronDown, CornerLeftUp, Flag, Trash2, Loader2, Pencil, Pin, PinOff, X } from "lucide-react";
import React from "react";
import { useTranslation } from "react-i18next";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { SidebarTrigger } from "@/shared/ui/sidebar";
import { HiOutlineUpload } from "react-icons/hi";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import type { Transition } from "framer-motion";
import { INTERACTIVE_SURFACE } from "@/shared/lib/consts";
import { returnFocusOnlyForKeyboard } from "@/shared/lib/focus-return";
import { NewChatIcon } from "@/shared/ui/new-chat-icon";
import { IncognitoIcon } from "@/shared/ui/incognito-icon";
import { SidePanelIcon } from "@/shared/ui/side-panel-icon";
import { RADIX_MOTION } from "@/shared/lib/motion/panels";
import { cn } from "@/shared/lib/utils";
import { HeaderTitleEditor } from "./HeaderTitleEditor";

// The private controls (the "Private" pill, the toggle, Save chat) come and go
// with a short fade-and-scale; reduced motion keeps only the fade.
const PRIVATE_SWAP: Transition = { duration: 0.24, ease: [0.22, 1, 0.36, 1] };
const MENU_ITEM =
  "flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-sm text-foreground transition-colors data-[highlighted]:bg-muted data-[highlighted]:text-foreground focus-visible:outline-none data-[highlighted]:outline-none";
const MENU_ICON = "flex h-7 w-7 items-center justify-center rounded-md bg-transparent text-muted-foreground";

type ChatHeaderProps = {
  /** The open conversation's title, shown with its actions. */
  title?: string | null;
  /** Goes back to the conversation this one is nested under; given only for a nested one. */
  onOpenParent?: () => void;
  /** That conversation's title, when it is known. */
  parentTitle?: string;
  /** Private mode can be switched here (a new chat, before its first message). */
  showPrivateToggle: boolean;
  isPrivateMode: boolean;
  onTogglePrivate: () => void;
  /** Saves the open private chat as a normal one. Given only for a stored
      private conversation, where "Save chat" takes the toggle's place. */
  onSaveConversation?: () => Promise<boolean>;
  /** The conversation is scrolled: its messages fade out under the header. */
  scrolled?: boolean;
  showConversationActions?: boolean;
  isConversationArchived?: boolean;
  isConversationReported?: boolean;
  conversationActionsOpen?: boolean;
  onConversationActionsOpenChange?: (open: boolean) => void;
  onRenameConversation?: (title: string) => Promise<void> | void;
  /** Absent where a conversation cannot be pinned: nested, or archived. */
  onTogglePinConversation?: () => void;
  isConversationPinned?: boolean;
  onArchiveConversation?: () => void;
  onUnarchiveConversation?: () => void;
  onReportConversation?: () => void;
  onDeleteConversation?: () => void;
  onShareConversation?: () => void;
  canShareConversation?: boolean;
  onNewChat?: () => void;
  isStreaming?: boolean;
  /** Opens and closes the conversation's side panel; absent where there is none. */
  onTogglePanel?: () => void;
  panelOpen?: boolean;
};

export default function ChatHeader({
  title: conversationTitle,
  onOpenParent,
  parentTitle,
  showPrivateToggle,
  isPrivateMode,
  onTogglePrivate,
  onSaveConversation,
  scrolled = false,
  showConversationActions = false,
  isConversationArchived = false,
  isConversationReported = false,
  conversationActionsOpen = false,
  onConversationActionsOpenChange,
  onRenameConversation,
  onTogglePinConversation,
  isConversationPinned = false,
  onArchiveConversation,
  onUnarchiveConversation,
  onReportConversation,
  onDeleteConversation,
  onShareConversation,
  canShareConversation = false,
  onNewChat,
  isStreaming = false,
  onTogglePanel,
  panelOpen = false,
}: ChatHeaderProps) {

  const { t } = useTranslation(["chat", "common"]);
  const privateHint = t("header.privateHint");
  const title = showConversationActions ? conversationTitle?.trim() || t("conversationRow.untitled") : "";
  const parentName = parentTitle || t("header.parent");
  const reduceMotion = useReducedMotion() ?? false;
  const [saving, setSaving] = React.useState(false);
  const [renaming, setRenaming] = React.useState(false);
  // Rename was picked: the field opens once the menu has closed, so that the
  // menu handing focus back cannot take it from the field.
  const renamePicked = React.useRef(false);
  const stopRenaming = React.useCallback(() => setRenaming(false), []);
  // Another conversation (or a new title) under an open field: leave it.
  React.useEffect(() => setRenaming(false), [conversationTitle]);
  const swapIn = reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9 };
  const swapShown = reduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1 };
  const canSave = isPrivateMode && Boolean(onSaveConversation);
  const handleSave = async () => {
    if (!onSaveConversation || saving) return;
    setSaving(true);
    try {
      await onSaveConversation();
    } finally {
      setSaving(false);
    }
  };

  // A private ("incognito") conversation is deliberately kept out of the
  // conversation list, so the actions that would publish it (Share) or manage
  // its listing (Archive / Delete) make no sense and are hidden entirely —
  // offering Share on a private chat in particular contradicts the mode, and
  // so does Report, which hands the chat's content to reviewers.
  const showShareAction = Boolean(onShareConversation) && !isPrivateMode;
  const showArchiveAction = !isPrivateMode;
  const showDeleteAction = !isPrivateMode;
  const showReportAction = !isConversationReported && !isPrivateMode;
  const showActionsMenu = showArchiveAction || showDeleteAction || showReportAction;

  // The conversation's menu opens from its title.
  const titleMenu = (
    <DropdownMenu.Root
      open={conversationActionsOpen}
      onOpenChange={onConversationActionsOpenChange}
    >
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          className={`group/title inline-flex h-10 min-w-0 max-w-md items-center gap-1.5 rounded-xl px-2.5 text-sm font-medium text-foreground transition-smooth ${INTERACTIVE_SURFACE} focus-ring data-[state=open]:bg-[hsl(var(--hover-surface))]`}
          aria-label={t("header.actions", { title })}
        >
          <span className="truncate">{title}</span>
          <ChevronDown
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]/title:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          sideOffset={8}
          align="start"
          onCloseAutoFocus={(event) => {
            if (!renamePicked.current) return returnFocusOnlyForKeyboard(event);
            renamePicked.current = false;
            event.preventDefault();
            setRenaming(true);
          }}
          className={`z-50 w-48 rounded-xl border border-border bg-background text-foreground shadow-lg p-1.5 focus:outline-none focus-visible:outline-none origin-[--radix-dropdown-menu-content-transform-origin] ${RADIX_MOTION.popover}`}
        >
          {onRenameConversation && (
            <DropdownMenu.Item
              onSelect={() => {
                renamePicked.current = true;
              }}
              className={MENU_ITEM}
            >
              <div className={MENU_ICON}>
                <Pencil size={16} />
              </div>
              <span>{t("common:actions.rename")}</span>
            </DropdownMenu.Item>
          )}
          {onTogglePinConversation && (
            <DropdownMenu.Item onSelect={onTogglePinConversation} className={MENU_ITEM}>
              <div className={MENU_ICON}>
                {isConversationPinned ? <PinOff size={16} /> : <Pin size={16} />}
              </div>
              <span>{isConversationPinned ? t("common:actions.unpin") : t("common:actions.pin")}</span>
            </DropdownMenu.Item>
          )}
          {showArchiveAction && (
            <DropdownMenu.Item
              onSelect={() => {
                if (isConversationArchived) {
                  onUnarchiveConversation?.();
                  return;
                }
                onArchiveConversation?.();
              }}
              className={MENU_ITEM}
            >
              <div className={MENU_ICON}>
                <Archive size={16} />
              </div>
              <span>{isConversationArchived ? t("header.unarchive") : t("common:actions.archive")}</span>
            </DropdownMenu.Item>
          )}
          {showReportAction && (
            <DropdownMenu.Item
              onSelect={() => {
                onReportConversation?.();
              }}
              className={MENU_ITEM}
            >
              <div className={MENU_ICON}>
                <Flag size={16} />
              </div>
              <span>{t("common:actions.report")}</span>
            </DropdownMenu.Item>
          )}
          {showDeleteAction && (showArchiveAction || showReportAction) && (
            <DropdownMenu.Separator className="my-1 h-px bg-border/60" />
          )}
          {showDeleteAction && (
            <DropdownMenu.Item
              onSelect={() => {
                onDeleteConversation?.();
              }}
              className="flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-sm text-destructive transition-colors data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive focus-visible:outline-none data-[highlighted]:outline-none"
            >
              <div className="flex h-7 w-7 items-center justify-center rounded-md bg-transparent text-destructive">
                <Trash2 size={16} />
              </div>
              <span>{t("common:actions.delete")}</span>
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );

  return (
    <div
      // Measured by popovers that open upwards (the "/" menu), so they stop
      // below the header instead of running under it.
      data-chat-header=""
      className="sticky top-0 z-40 w-full px-3 py-2 md:px-6 md:py-3"
    >
      {/* No line under the header: the messages scrolling away fade into the
          page's own colour, from just behind the title (HEADER_UNDERLAP) down. A
          gradient over them rather than a backdrop blur (plan 45): a blur over
          moving messages is redone on every frame. */}
      <div
        aria-hidden="true"
        data-testid="chat-header-fade"
        className={cn(
          "pointer-events-none absolute inset-x-0 -bottom-4 h-8 bg-gradient-to-b from-background from-15% to-transparent transition-opacity duration-200 md:h-10",
          scrolled ? "opacity-100" : "opacity-0",
        )}
      />
      <div className="relative flex w-full items-center gap-1.5 md:gap-3">
        <SidebarTrigger
          data-tour="menu"
          aria-label={t("header.toggleSidebar")}
          className="inline-flex h-10 w-10 rounded-xl bg-transparent text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-visible:ring-2 focus-visible:ring-ring md:hidden [&_svg]:size-5"
        />
        {onOpenParent && (
          <button
            type="button"
            onClick={onOpenParent}
            aria-label={t("header.backTo", { title: parentName })}
            // On a phone the arrow alone: the row keeps its room for the title.
            className={cn(
              "inline-flex h-10 max-w-[12rem] shrink-0 items-center gap-2 rounded-xl px-2.5 text-sm text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-ring",
              title && "md:-mr-2",
            )}
          >
            <CornerLeftUp className="h-4 w-4 shrink-0" aria-hidden />
            <span className={cn("truncate", title && "hidden sm:inline")}>{parentName}</span>
          </button>
        )}
        {title && !showActionsMenu && (
          <span className="min-w-0 truncate px-2.5 text-sm font-medium text-foreground">{title}</span>
        )}
        {title && showActionsMenu && renaming && onRenameConversation && (
          <HeaderTitleEditor title={title} onSubmit={onRenameConversation} onClose={stopRenaming} />
        )}
        {title && showActionsMenu && !renaming && titleMenu}
        <div className="ml-auto flex shrink-0 items-center gap-0.5 md:gap-1">
          <AnimatePresence initial={false} mode="popLayout">
            {isPrivateMode && (
              <motion.div
                key="private-pill"
                layout
                initial={swapIn}
                animate={swapShown}
                exit={swapIn}
                transition={PRIVATE_SWAP}
                className="mr-0.5 md:mr-1"
              >
                {/* No tooltip: the pill speaks for itself. Screen readers still
                    get the meaning from aria-label. */}
                {showPrivateToggle ? (
                  <button
                    type="button"
                    onClick={onTogglePrivate}
                    onMouseDown={(e) => e.preventDefault()}
                    aria-pressed="true"
                    aria-label={t("header.privateOnAria", { hint: privateHint })}
                    data-testid="private-pill"
                    className="group inline-flex h-9 items-center gap-1.5 rounded-full border border-primary/35 bg-primary/15 pl-2.5 pr-2 text-sm font-medium text-primary transition-colors hover:bg-primary/25 focus-ring"
                  >
                    <PrivatePillIcon reduceMotion={reduceMotion} />
                    <span className="hidden sm:inline">{t("header.private")}</span>
                    <X
                      className="h-3.5 w-3.5 opacity-60 transition-opacity group-hover:opacity-100"
                      aria-hidden="true"
                    />
                  </button>
                ) : (
                  <span
                    role="status"
                    aria-label={t("header.privateAria", { hint: privateHint })}
                    data-testid="private-pill"
                    className="inline-flex h-9 items-center gap-1.5 rounded-full border border-primary/35 bg-primary/15 px-2.5 text-sm font-medium text-primary"
                  >
                    <PrivatePillIcon reduceMotion={reduceMotion} />
                    <span className="hidden sm:inline">{t("header.private")}</span>
                  </span>
                )}
              </motion.div>
            )}
            {canSave ? (
              <motion.div
                key="save-chat"
                layout
                initial={swapIn}
                animate={swapShown}
                exit={swapIn}
                transition={PRIVATE_SWAP}
              >
                <Tooltip delayDuration={0}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => void handleSave()}
                      onMouseDown={(e) => e.preventDefault()}
                      disabled={saving}
                      aria-busy={saving || undefined}
                      aria-label={t("header.saveChat")}
                      className="inline-flex h-10 w-10 items-center justify-center gap-2 rounded-xl bg-primary font-medium text-primary-foreground shadow-[0_0_22px_-6px_hsl(var(--primary)/0.75)] transition-[filter,box-shadow,opacity] hover:shadow-[0_0_28px_-4px_hsl(var(--primary)/0.85)] hover:brightness-110 focus-ring disabled:opacity-70 sm:w-auto sm:px-3.5"
                    >
                      {saving ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
                      )}
                      <span className="hidden sm:inline">{t("header.saveChat")}</span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" align="center">
                    <p>{t("header.saveHint")}</p>
                  </TooltipContent>
                </Tooltip>
              </motion.div>
            ) : (
              !isPrivateMode &&
              showPrivateToggle && (
                <motion.div
                  key="private-toggle"
                  layout
                  initial={swapIn}
                  animate={swapShown}
                  exit={swapIn}
                  transition={PRIVATE_SWAP}
                >
                  <Tooltip delayDuration={0}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={onTogglePrivate}
                        onMouseDown={(e) => e.preventDefault()}
                        aria-pressed="false"
                        data-tour="private"
                        aria-label={t("header.privateChat")}
                        className={`inline-flex h-10 w-10 items-center justify-center rounded-xl text-muted-foreground hover:text-foreground transition-smooth ${INTERACTIVE_SURFACE} focus-ring`}
                      >
                        <IncognitoIcon />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" align="center">
                      <p>{t("header.privateChat")}</p>
                    </TooltipContent>
                  </Tooltip>
                </motion.div>
              )
            )}
          </AnimatePresence>
          {showConversationActions && (
            <>
              {onNewChat && (
                <Tooltip delayDuration={0}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={onNewChat}
                      onMouseDown={(e) => e.preventDefault()}
                      className={`md:hidden inline-flex items-center justify-center rounded-xl h-10 w-10 text-foreground transition-smooth ${INTERACTIVE_SURFACE} focus-ring`}
                      aria-label={t("header.newChat")}
                    >
                      <NewChatIcon />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" align="center" className="md:hidden">
                    <p>{t("header.newChat")}</p>
                  </TooltipContent>
                </Tooltip>
              )}
              {showShareAction && (
                <Tooltip delayDuration={0}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={onShareConversation}
                      onMouseDown={(e) => e.preventDefault()}
                      disabled={!canShareConversation || isStreaming}
                      className={`inline-flex items-center justify-center rounded-xl h-10 w-10 text-foreground transition-smooth ${INTERACTIVE_SURFACE} focus-ring disabled:pointer-events-none disabled:opacity-40`}
                      aria-label={t("header.shareAria")}
                    >
                      <HiOutlineUpload className="h-5 w-5" aria-hidden="true" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" align="center">
                    <p>{t("header.share")}</p>
                  </TooltipContent>
                </Tooltip>
              )}
              {onTogglePanel && (
                <Tooltip delayDuration={0}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={onTogglePanel}
                      onMouseDown={(e) => e.preventDefault()}
                      aria-pressed={panelOpen}
                      className={`inline-flex items-center justify-center rounded-xl h-10 w-10 text-foreground transition-smooth ${INTERACTIVE_SURFACE} focus-ring ${panelOpen ? "bg-[hsl(var(--hover-surface))]" : ""}`}
                      aria-label={t("panel.button")}
                    >
                      <SidePanelIcon className="h-5 w-5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" align="center">
                    <p>{t("panel.button")}</p>
                  </TooltipContent>
                </Tooltip>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** The pill's incognito mark: settles in with a small tilt when private mode starts. */
function PrivatePillIcon({ reduceMotion }: { reduceMotion: boolean }) {
  return (
    <motion.span
      className="inline-flex"
      initial={reduceMotion ? false : { rotate: -14, scale: 0.7 }}
      animate={{ rotate: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 420, damping: 16 }}
    >
      <IncognitoIcon className="h-[18px] w-[18px]" />
    </motion.span>
  );
}
