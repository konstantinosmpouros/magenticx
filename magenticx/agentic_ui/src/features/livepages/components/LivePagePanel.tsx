/**
 * An open live page, beside the chat in the canvas's place: the page itself in
 * a closed frame, or its files. The frame stays as it is while the panel is
 * resized, covers the chat or shows the files, so what the reader did in the
 * page is not lost; only another version, or a new address for one that
 * expired, loads it again.
 *
 * The page is the agent's code. Its frame is sandboxed (scripts and forms, no
 * origin, no way to the app or out of the frame; the bridge's policy says the
 * same). Three things of it are heard outside: text it offers for the message
 * box (`usePageMessages`), that its code broke (`LivePageTrouble`), and which
 * part of it the user picked to ask about (`LivePageAskBar`).
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { FileQuestion, RotateCw, TriangleAlert, type LucideIcon } from "lucide-react";

import { useToast } from "@/shared/hooks/use-toast";
import { LIVE_PAGE_TEXT_LIMIT } from "@/shared/lib/livePages";
import type { LivePageAskControl, LivePageSlot, LivePageTarget, LivePageVersion } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useKeyboardInset } from "@/features/canvas/hooks/useKeyboardInset";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { Button } from "@/shared/ui/button";

import { useLivePageAddress } from "../hooks/useLivePageAddress";
import { useLivePageDownload } from "../hooks/useLivePageDownload";
import { usePageAsk } from "../hooks/usePageAsk";
import { usePageMessages } from "../hooks/usePageMessages";
import { fixRequest } from "../lib/pageError";
import { versionsOfPage } from "../lib/pageVersions";
import { LivePageAskBar } from "./page_parts/LivePageAskBar";
import { LivePageFiles } from "./page_parts/LivePageFiles";
import { LivePageHeader, type LivePageView } from "./page_parts/LivePageHeader";
import { LivePageTrouble } from "./page_parts/LivePageTrouble";

/** Nothing to show: what happened, and the way on. */
function PageMessage({
  icon: Icon,
  title,
  body,
  action,
  alert = false,
}: {
  icon: LucideIcon;
  title: string;
  body: string;
  action: { label: string; icon?: LucideIcon; run: () => void };
  alert?: boolean;
}) {
  const ActionIcon = action.icon;
  return (
    <div className="absolute inset-0 flex items-center justify-center px-6">
      <div role={alert ? "alert" : "status"} className="flex max-w-sm flex-col items-center text-center">
        <span className="mb-4 grid size-12 place-items-center rounded-2xl bg-muted text-muted-foreground">
          <Icon className="size-6" aria-hidden />
        </span>
        <h3 className="text-base font-semibold text-foreground">{title}</h3>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{body}</p>
        <Button variant="outline" size="sm" onClick={action.run} className="mt-5 gap-1.5">
          {ActionIcon ? <ActionIcon className="size-4" aria-hidden /> : null}
          {action.label}
        </Button>
      </div>
    </div>
  );
}

const isTextField = (element: Element | null): boolean => Boolean(element?.matches("input, textarea, [contenteditable='true']"));

export function LivePagePanel({
  target,
  versions,
  loading,
  slot,
  onSelectVersion,
  onText,
  onBack = null,
  ask,
}: {
  target: LivePageTarget;
  /** Every page version of the conversation. */
  versions: readonly LivePageVersion[];
  /** The conversation is still loading, so its pages are not known yet. */
  loading: boolean;
  slot: LivePageSlot;
  onSelectVersion: (versionId: string) => void;
  /** Adds text to the message box; null where there is none. */
  onText: ((text: string) => void) | null;
  /** Back to the side panel the page was opened from; null when it was opened from its card. */
  onBack?: (() => void) | null;
  /** Asks the agent about the page; null where nothing can be sent. */
  ask: LivePageAskControl | null;
}) {
  const { t } = useTranslation(["livepages", "common"]);
  const format = useFormatters();
  const { toast } = useToast();
  const [view, setView] = useState<LivePageView>("page");
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  // A link in the page to another of its files: a new document, at the same address for us.
  const [followed, setFollowed] = useState(0);
  const section = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  // What stands at the foot rises above a phone's keyboard.
  const keyboard = useKeyboardInset(stage);

  // Known once, it stays while the answer that made it goes from live to stored.
  const found = versions.find((one) => one.versionId === target.versionId) ?? null;
  const lastFound = useRef(found);
  if (found) lastFound.current = found;
  const page = lastFound.current?.versionId === target.versionId ? lastFound.current : null;

  const { address, failed, retry } = useLivePageAddress(target, page !== null);
  const { downloading, download } = useLivePageDownload(target);
  const url = address?.url ?? null;
  const request = usePageAsk({ control: ask, page, versions, onSelectVersion });
  const rest = () => section.current?.focus({ preventScroll: true });

  /** Where the page covers the chat, makes room for it. */
  const uncoverChat = () => {
    if (slot.fullscreen) slot.onToggleFullscreen();
    else if (!slot.canToggleFullscreen) slot.onClose();
  };
  const addToMessage = (text: string) => {
    if (!onText) return;
    onText(text);
    // The message box must be in view for the reader to see what was added.
    uncoverChat();
  };
  usePageMessages(frame, {
    onText: addToMessage,
    onTooLong: () =>
      toast({
        title: t("send.tooLong"),
        description: t("send.tooLongBody", { limit: format.number(LIVE_PAGE_TEXT_LIMIT) }),
        variant: "destructive",
      }),
  });

  // The keyboard comes along (Escape closes), and goes back to where it was.
  useEffect(() => {
    const node = section.current;
    const before = document.activeElement;
    if (!isTextField(before)) node?.focus({ preventScroll: true });
    return () => {
      const held = node?.contains(document.activeElement) || document.activeElement === document.body;
      if (held && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  // Out of full screen first, or the next page would open covering the chat.
  const goBack = onBack
    ? () => {
        if (slot.fullscreen) slot.onToggleFullscreen();
        onBack();
      }
    : null;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.stopPropagation();
    if (slot.fullscreen) slot.onToggleFullscreen();
    else (goBack ?? slot.onClose)();
  };

  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label={page ? t("panel.label", { title: page.title }) : t("card.kind")}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background focus:outline-none"
      onKeyDown={onKeyDown}
      data-testid="live-page-panel"
    >
      <LivePageHeader
        page={page}
        versions={page ? versionsOfPage(versions, page.folder) : []}
        view={view}
        onView={setView}
        downloading={downloading}
        onDownload={() => page && void download(page)}
        onSelectVersion={onSelectVersion}
        onBack={goBack}
        slot={slot}
      />
      <div ref={stage} className="relative min-h-0 flex-1 overflow-hidden">
        {!page && !loading ? (
          <PageMessage
            icon={FileQuestion}
            title={t("panel.goneTitle")}
            body={t("panel.goneBody")}
            action={{ label: t("common:actions.close"), run: slot.onClose }}
          />
        ) : failed ? (
          <PageMessage
            alert
            icon={TriangleAlert}
            title={t("panel.errorTitle")}
            body={t("panel.errorBody")}
            action={{ label: t("common:actions.retry"), icon: RotateCw, run: retry }}
          />
        ) : (
          <>
            {url ? (
              <iframe
                key={target.versionId}
                ref={frame}
                sandbox="allow-scripts allow-forms"
                // For a page's own "copy" button, in a click.
                allow="clipboard-write"
                referrerPolicy="no-referrer"
                src={url}
                title={page?.title}
                onLoad={() => {
                  if (loadedUrl === url) setFollowed((count) => count + 1);
                  setLoadedUrl(url);
                }}
                // Hidden, not removed, under the files: the page keeps its place and its answers.
                className={cn("absolute inset-0 h-full w-full border-0 bg-white", view === "files" && "invisible")}
              />
            ) : null}
            {url && loadedUrl === url ? null : (
              <div
                className="loading-skeleton pointer-events-none absolute inset-0"
                aria-busy="true"
                aria-label={t("panel.loading")}
                role="status"
                data-testid="live-page-loading"
              />
            )}
            {page && url ? (
              <div
                className="pointer-events-none absolute inset-x-3 bottom-3 z-10 flex flex-col gap-2 sm:inset-x-4 sm:bottom-4"
                style={keyboard > 0 ? { transform: `translateY(-${keyboard}px)` } : undefined}
              >
                <LivePageTrouble
                  key={`${page.versionId} ${url}`}
                  frame={frame}
                  hidden={view === "files"}
                  onAskToFix={onText ? (error) => addToMessage(fixRequest(page.title, error)) : null}
                  onDismiss={rest}
                />
                {ask ? (
                  <LivePageAskBar
                    frame={frame}
                    stage={stage}
                    page={page}
                    load={`${page.versionId} ${url} ${followed}`}
                    hidden={view === "files"}
                    working={request.working}
                    waitingFor={ask.waiting?.for ?? null}
                    onShowWaiting={() => {
                      uncoverChat();
                      ask.waiting?.show();
                    }}
                    reason={ask.blockedReason ?? (ask.runActive || request.working ? t("ask.wait") : null)}
                    onSend={request.send}
                    onRest={rest}
                  />
                ) : null}
              </div>
            ) : null}
          </>
        )}
        {page && view === "files" ? (
          <LivePageFiles page={page} downloading={downloading} onDownload={() => void download(page)} />
        ) : null}
      </div>
    </section>
  );
}
