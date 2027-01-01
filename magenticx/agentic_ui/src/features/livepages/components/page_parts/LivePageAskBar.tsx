/**
 * The ask bar at the foot of an open live page: a small pill with a pick button
 * and Ask agent, which opens into one line to write in (`LivePageAskLine`). A
 * part of the page can be picked first, with the button or a right click
 * (`LivePageAskMenu`); the page's own script finds and outlines it, and tells
 * where it is. What the page says is only ever shown as a quote and sent along
 * with the user's words, and nothing leaves without their Send.
 *
 * Written here, in the looks of the canvas's pill (`askPill`): no ready-made
 * part speaks with a frame.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { motion, useReducedMotion } from "framer-motion";
import { SquareDashedMousePointer } from "lucide-react";

import { CanvasHint } from "@/features/canvas/components/canvas_parts/CanvasHint";
import { useNarrowWidth } from "@/features/canvas/hooks/useNarrowWidth";
import { ASK_PILL, askButton } from "@/features/canvas/lib/askPill";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { LivePagePickOffSchema, LivePagePickedSchema, LivePagePressSchema } from "@/shared/lib/schemas";
import type { LivePagePicked, LivePageVersion, PageAskRef } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { Orb } from "@/shared/ui/orb";
import { Popover, PopoverAnchor, PopoverContent } from "@/shared/ui/popover";

import { useFrameMessage } from "../../hooks/useFrameMessage";
import { usePageWhere } from "../../hooks/usePageWhere";
import { pageAskOf, pageAskQuote } from "../../lib/pageAsk";
import { tellPage, userJustPressed } from "../../lib/pageFrame";
import { LivePageAskLine } from "./LivePageAskLine";
import { LivePageAskMenu } from "./LivePageAskMenu";

/** Under this panel width the pill is the orb alone. */
const COMPACT_PX = 280;

const PICK_BUTTON =
  "touch-hit relative flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 [touch-action:manipulation] hover:bg-muted hover:text-foreground focus-ring aria-disabled:opacity-45 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted-foreground aria-pressed:bg-primary/12 aria-pressed:text-primary data-[picked]:bg-primary/12 data-[picked]:text-primary [@media(pointer:coarse)]:size-11";

export function LivePageAskBar({
  frame,
  stage,
  page,
  load,
  hidden,
  working,
  waitingFor,
  reason,
  onShowWaiting,
  onSend,
  onRest,
}: {
  frame: RefObject<HTMLIFrameElement>;
  /** What the frame fills: the menu is placed in it. */
  stage: RefObject<HTMLElement>;
  page: LivePageVersion;
  /** Which load of the frame this is: another one knows nothing of what was picked. */
  load: string;
  /** The files are shown over the page. */
  hidden: boolean;
  /** The answer to this bar's last request is being written. */
  working: boolean;
  /** What that answer waits for from the user, or null while it goes on. */
  waitingFor: "approval" | "question" | null;
  /** Brings the card or the question in the chat to the user. */
  onShowWaiting: () => void;
  /** Why the agent cannot be asked now, or null. */
  reason: string | null;
  /** Sends the words; what they are about may take a moment to find out. True once the answer has started. */
  onSend: (words: string, about: () => Promise<PageAskRef>) => Promise<boolean>;
  /** The bar let go of the focus, which needs a place in the panel. */
  onRest: () => void;
}) {
  const { t } = useTranslation("livepages");
  const reduce = useReducedMotion() ?? false;
  const compact = useNarrowWidth(stage, COMPACT_PX);
  const where = usePageWhere(frame);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [told, setTold] = useState(false);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<LivePagePicked | null>(null);
  const [menu, setMenu] = useState<LivePagePicked | null>(null);
  const [seenLoad, setSeenLoad] = useState(load);
  if (seenLoad !== load) {
    setSeenLoad(load);
    setPicking(false);
    setPicked(null);
    setMenu(null);
  }

  const input = useRef<HTMLInputElement>(null);
  const askRef = useRef<HTMLButtonElement>(null);
  const pickRef = useRef<HTMLButtonElement>(null);
  /** Where the focus goes once what had it is gone. */
  const focusNext = useRef<"ask" | "pick" | null>(null);
  useEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next === "ask") askRef.current?.focus();
    if (next === "pick") pickRef.current?.focus();
  });

  const pick = (on: boolean) => {
    setPicking(on);
    tellPage(frame, { type: "magenticx:page-pick", on });
    // The keyboard goes into the page, to move in it and pick with Enter.
    if (on) frame.current?.focus();
    else focusNext.current = "pick";
  };
  const take = (part: LivePagePicked) => {
    setPicked(part);
    setPicking(false);
    setOpen(true);
    input.current?.focus();
  };
  const unpick = () => {
    setPicked(null);
    tellPage(frame, { type: "magenticx:page-clear" });
  };

  useFrameMessage(frame, LivePagePickedSchema, (part) => {
    if (!hidden && !working && part.by === "pick" && picking) take(part);
    else if (!hidden && part.by === "menu" && userJustPressed()) setMenu(part);
    else tellPage(frame, { type: "magenticx:page-clear" });
  });
  useFrameMessage(frame, LivePagePickOffSchema, () => {
    if (!picking) return;
    setPicking(false);
    focusNext.current = "pick";
  });
  useFrameMessage(frame, LivePagePressSchema, () => setMenu(null));

  // Escape stops the picking wherever the focus is, before it closes the line or the panel.
  const stopPicking = useRef(() => pick(false));
  useEffect(() => {
    stopPicking.current = () => pick(false);
  });
  useEffect(() => {
    if (!picking) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      stopPicking.current();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [picking]);
  // Nothing can be picked under the files, or while the agent is at it.
  const away = hidden || working;
  useEffect(() => {
    if (!away) return;
    setMenu(null);
    setPicking(false);
    tellPage(frame, { type: "magenticx:page-pick", on: false });
  }, [away, frame]);

  const close = () => {
    setOpen(false);
    unpick();
    focusNext.current = "ask";
  };
  const send = async () => {
    const words = draft.trim();
    if (!words || reason) return;
    setOpen(false);
    onRest();
    const started = await onSend(words, async () => pageAskOf(page, picked ?? (await where()), picked?.element ?? null));
    if (started) {
      setDraft("");
      unpick();
    } else setOpen(true);
  };

  const pickButton = (
    <CanvasHint label={reason ?? (picking ? t("ask.pickStop") : t("ask.pick"))} side="top">
      <button
        ref={pickRef}
        type="button"
        aria-label={t("ask.pick")}
        aria-pressed={picking}
        aria-disabled={reason ? true : undefined}
        data-picked={picked ? "" : undefined}
        className={PICK_BUTTON}
        onClick={() => (reason ? setTold(true) : pick(!picking))}
      >
        <SquareDashedMousePointer className="size-[18px]" aria-hidden />
      </button>
    </CanvasHint>
  );

  const waits = working && waitingFor ? t(`ask.waiting.${waitingFor}`) : null;
  const face = waits ? "waiting" : working ? "working" : open ? "line" : "pill";
  return (
    <>
      {/* There before its words, or a screen reader would not say them. */}
      <p role="status" className="sr-only" data-testid="live-page-ask-status">
        {waits ?? (working ? t("ask.working") : picking ? t("ask.picking") : null)}
      </p>
      {hidden ? null : (
        <motion.div
          key={face}
          initial={reduce ? false : { opacity: 0, y: 8, scale: face === "line" ? 0.97 : 1 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.2, ease: EASE_ENTER }}
          className="flex justify-center"
          data-testid="live-page-ask-bar"
          data-face={face}
        >
          {waits ? (
            <CanvasHint label={t("ask.waiting.show")} side="top">
              <button
                type="button"
                aria-label={waits}
                onClick={onShowWaiting}
                className={cn(
                  ASK_PILL,
                  "gap-2 border-primary/40 py-1.5 pl-2 text-[13px] font-medium transition-colors duration-150 motion-reduce:transition-none [touch-action:manipulation] hover:bg-muted focus-ring [@media(pointer:coarse)]:min-h-11",
                  compact ? "pr-2" : "pr-3.5",
                )}
              >
                <Orb size={22} />
                {compact ? null : <span className="truncate">{waits}</span>}
              </button>
            </CanvasHint>
          ) : face === "working" ? (
            <div className={cn(ASK_PILL, "gap-2 py-1.5 pl-2 text-[13px] font-medium", compact ? "pr-2" : "pr-3.5")} aria-hidden>
              <Orb size={22} state="thinking" />
              {compact ? null : <span className="truncate">{t("ask.working")}</span>}
            </div>
          ) : face === "line" ? (
            <LivePageAskLine
              input={input}
              about={pageAskQuote(t, {
                title: page.title,
                section: picked?.section ?? null,
                element: picked?.element ?? null,
              })}
              picked={picked !== null}
              picking={picking}
              draft={draft}
              reason={reason}
              pickButton={pickButton}
              onDraft={setDraft}
              onUnpick={() => {
                unpick();
                input.current?.focus();
              }}
              onSend={() => void send()}
              onClose={close}
            />
          ) : (
            <Popover open={told && reason !== null} onOpenChange={setTold}>
              <PopoverAnchor asChild>
                <div role="group" aria-label={t("ask.bar")} className={ASK_PILL}>
                  {pickButton}
                  {picking ? (
                    <span className="px-2 pr-3 text-[13px] leading-snug" aria-hidden>
                      {t("ask.picking")}
                    </span>
                  ) : (
                    <CanvasHint label={reason ?? t("ask.hint")} side="top">
                      <button
                        ref={askRef}
                        type="button"
                        aria-label={t("ask.askAgent")}
                        aria-disabled={reason ? true : undefined}
                        className={askButton(compact)}
                        onClick={() => (reason ? setTold(true) : setOpen(true))}
                      >
                        <Orb size={compact ? 20 : 18} />
                        {compact ? null : <span className="whitespace-nowrap">{t("ask.askAgent")}</span>}
                      </button>
                    </CanvasHint>
                  )}
                </div>
              </PopoverAnchor>
              <PopoverContent
                side="top"
                align="center"
                collisionPadding={12}
                className="max-w-72 px-3 py-2"
                onOpenAutoFocus={(event) => event.preventDefault()}
              >
                <p role="status" className="text-sm text-muted-foreground">
                  {reason}
                </p>
              </PopoverContent>
            </Popover>
          )}
        </motion.div>
      )}
      <LivePageAskMenu
        at={menu?.at ?? null}
        stage={stage}
        reason={reason}
        onAsk={() => {
          if (!menu) return;
          if (picking) tellPage(frame, { type: "magenticx:page-pick", on: false });
          tellPage(frame, { type: "magenticx:page-keep" });
          setMenu(null);
          take(menu);
        }}
        onClose={() => {
          if (menu) tellPage(frame, { type: "magenticx:page-clear" });
          setMenu(null);
        }}
        onDone={() => {
          if (input.current) input.current.focus();
          else if (document.activeElement === document.body) frame.current?.focus();
        }}
      />
    </>
  );
}
