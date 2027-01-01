/**
 * Where the document canvas sits beside the chat (plan 44 §3 "Layout"): the
 * chat on the left, the document docked on the right at ~55% of the card,
 * its left edge dragged to resize (remembered on this device). Full screen
 * covers the chat; on a phone, or in a window too narrow to share, the
 * canvas always covers it. The chat stays mounted under it either way, so
 * closing the canvas finds the conversation exactly as it was.
 *
 * A live page (`LivePagePanel`) opens in the document's place, with its width,
 * its drag edge and its full screen: the parent says which of the two it is, a
 * document first. The page renders itself (`page.render`) from what the dock
 * gives it, and stays mounted while the dock is resized or covers the chat.
 *
 * Without a document open this is just the chat column. The canvas itself
 * loads as its own chunk (`documentCanvasModule`: warmed while idle, the
 * skeleton meanwhile, never a suspending lazy) behind an error boundary, so a
 * crash in the editor never takes the chat down with it.
 *
 * The same slot holds the chat's own side panels (`SideDockContext`, e.g.
 * Deep research's details): docked at the chat's level, 420px, sliding in
 * from the right, no scrim and no focus trap. The panel renders itself into
 * the slot through a portal. Where the canvas would cover the chat (phone,
 * narrow window: the same rule) `canDock` is false and the panel is its own
 * overlay sheet instead. One thing holds the slot at a time: the parent
 * closes the canvas when a panel opens, and the panel when the canvas does,
 * in one commit.
 *
 * A side panel opening from nothing or closing to nothing moves with the chat:
 * the slot comes in from the right edge and the chat narrows by as much in the
 * same frames, and the way back (as the app's own sidebar does on the left). That
 * is layout, on purpose: with a transform the chat could only jump to its new
 * width while the panel was still on its way. Handing the slot from the canvas to a panel or back is one step: the
 * slot keeps its width (the newcomer takes the room the other had, until the
 * slot closes or the user drags its edge), so the chat neither reflows nor
 * scrolls, and only the content changes — the leaving one lifted out of the
 * flow and fading, the arriving one fading in with a small shift (opacity
 * only under reduced motion). A live page changes hands the same way but at its
 * own width, and leaves the panel its own: it is made to be looked at, and a
 * panel's width would show its phone layout.
 */
import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion, type TargetAndTransition } from "framer-motion";

import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useResizablePanel } from "@/shared/hooks/useResizablePanel";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER, EASE_EXIT } from "@/shared/lib/motion/panels";
import type { LivePageSlot } from "@/shared/lib/types";
import { SideDockContext, type SideDock } from "@/shared/lib/sideDock";
import { SectionBoundary } from "@/shared/ui/SectionBoundary";

import { useChatHeaderHeight } from "../hooks/useChatHeaderHeight";
import { CanvasSkeleton } from "./canvas_parts/CanvasStates";
import type { DocumentCanvasProps } from "./DocumentCanvas";
import { useDocumentCanvas, useWarmDocumentCanvas } from "./documentCanvasModule";

/** The canvas's share of the card until the user drags it (plan 44: ~55%). */
const DEFAULT_SHARE = 0.55;

const CANVAS_PANEL = {
  storageKey: "magenticx:canvas:width",
  min: 380,
  max: 1600,
  defaultWidth: (area: number) => area * DEFAULT_SHARE,
  // The chat keeps a readable column (and its composer) beside the document.
  siblingMin: 360,
  // Narrower than this, chat and document can't both be read: cover the chat.
  dockMinArea: 760,
} as const;

/** What the dock needs to show a document; everything else is the canvas's own. */
export type CanvasDockDocument = Omit<
  DocumentCanvasProps,
  "compact" | "canToggleFullscreen" | "fullscreen" | "onToggleFullscreen"
>;

/** A live page in the document's place. */
export type CanvasDockPage = {
  /** What it is called where it could not be shown ("The … could not be shown"). */
  label: string;
  render: (slot: LivePageSlot) => ReactNode;
  onClose: () => void;
};

/** The side panel holding the slot instead of a document (owned by the parent, like the document). */
export type CanvasDockAside = {
  openId: string | null;
  label: string;
  onOpen: (id: string, anchor?: HTMLElement | null) => void;
  onClose: (id: string) => void;
};

/** A docked side panel's width: the canvas's narrowest, so the same room rule holds. */
const ASIDE_WIDTH = 420;

/** Seconds. Both ways end softly: the chat stays in view and must not stop dead. */
const ASIDE_TIMING = { open: 0.34, close: 0.28 } as const;

/** The side panel beside the chat: `--dock-open` is how much of its width it has (`asideStyle`). */
function asideVariants(reduce: boolean, gone: TargetAndTransition) {
  const away = reduce ? { opacity: 0, "--dock-open": 1 } : { opacity: 1, "--dock-open": 0 };
  const moving = (duration: number) => ({ duration: reduce ? 0.12 : duration, ease: EASE_ENTER });
  return {
    away,
    shown: { opacity: 1, "--dock-open": 1, transition: moving(ASIDE_TIMING.open) },
    gone: (handing: boolean) => (handing ? gone : { ...away, transition: moving(ASIDE_TIMING.close) }),
  };
}

/** Full width always, so nothing inside re-wraps; what it has not got yet hangs past the right edge. */
const asideStyle = (width: string): CSSProperties => ({
  width,
  marginRight: `calc(${width} * (var(--dock-open, 1) - 1))`,
});

/**
 * Content leaving in a handover is lifted out of the flow where it stood, so
 * what arrives takes the room at once. Read off the dock (`data-slot`), because
 * what is leaving no longer re-renders.
 */
const LIFTED = {
  aside: "group-data-[slot=document]/dock:absolute group-data-[slot=document]/dock:inset-y-0 group-data-[slot=document]/dock:right-0",
  document: "group-data-[slot=aside]/dock:absolute group-data-[slot=aside]/dock:inset-y-0 group-data-[slot=aside]/dock:right-0",
} as const;

/** What holds the docked slot beside the chat; a page and a document are one place (`data-slot`). */
type Slot = "document" | "page" | "aside" | null;

/**
 * The slot changing hands (canvas ⇄ side panel): the arriving content fades in
 * with a small shift, the leaving one (lifted out of the flow) fades out. The
 * variant's `custom` is whether this is a handover; opening from nothing and
 * closing to nothing keep their own motion.
 */
function handoverVariants(reduce: boolean): Record<"from" | "shown" | "gone", TargetAndTransition> {
  return {
    from: { opacity: 0, x: reduce ? 0 : 8 },
    shown: { opacity: 1, x: 0, transition: { duration: reduce ? 0.12 : 0.18, ease: EASE_ENTER } },
    gone: { opacity: 0, transition: { duration: reduce ? 0.08 : 0.12, ease: EASE_EXIT } },
  };
}

/** The canvas: its chunk's component, or the skeleton while that loads. */
function LoadedCanvas(props: DocumentCanvasProps) {
  const DocumentCanvas = useDocumentCanvas();
  return DocumentCanvas ? <DocumentCanvas {...props} /> : <CanvasSkeleton />;
}

export function CanvasDock({
  document,
  page = null,
  aside = null,
  children,
}: {
  /** The open document, or null for the chat alone. */
  document: CanvasDockDocument | null;
  /** The open live page, in the same place; a document goes first. */
  page?: CanvasDockPage | null;
  /** The chat's side panels; null where there are none (a share). */
  aside?: CanvasDockAside | null;
  /** The chat column. */
  children: ReactNode;
}) {
  const { t } = useTranslation("canvas");
  const isPhone = useIsMobile();
  // The width the slot keeps when it changes hands (px), until it closes or is dragged.
  const [held, setHeld] = useState<number | null>(null);
  // It changed hands between a side panel and what stands in the canvas's place.
  const [handover, setHandover] = useState(false);
  const panel = useResizablePanel({
    ...CANVAS_PANEL,
    label: t("dock.resize"),
    heldWidth: held,
    onResize: () => setHeld(null),
  });
  const [fullscreen, setFullscreen] = useState(false);
  const covers = isPhone || panel.layout === "drawer";
  const filled = Boolean(document || page);
  const docked = filled && !covers && !fullscreen;
  const chatRef = useRef<HTMLDivElement>(null);
  // Docked beside the chat, the canvas header takes the chat header's height,
  // so the two rows of buttons line up across the split.
  const chatHeaderHeight = useChatHeaderHeight(chatRef, docked);
  // A chat with a canvas warms its chunk while idle: Open then has nothing to wait for.
  useWarmDocumentCanvas(aside !== null);

  const close = () => {
    setFullscreen(false);
    (document ?? page)?.onClose();
  };

  const reduce = useReducedMotion() ?? false;
  const [host, setHost] = useState<HTMLElement | null>(null);
  const asideOpen = Boolean(aside?.openId) && !filled && !covers;

  // Who holds the slot, and the width it had the moment it changes hands.
  // Set during render (React's "adjust state on a prop change"), so the
  // newcomer's very first frame already has the old width: no reflow at all.
  const slot: Slot = docked ? (document ? "document" : "page") : asideOpen ? "aside" : null;
  const [lastSlot, setLastSlot] = useState<Slot>(slot);
  const asideRef = useRef<HTMLElement>(null);
  const documentRef = useRef<HTMLDivElement>(null);
  if (slot !== lastSlot) {
    setLastSlot(slot);
    const swaps = slot !== null && lastSlot !== null;
    const ownWidth = slot === "page" || lastSlot === "page";
    const leaving = lastSlot === "aside" ? asideRef.current : documentRef.current;
    const width = swaps && !ownWidth ? (leaving?.getBoundingClientRect().width ?? 0) : 0;
    setHeld(width > 0 ? Math.round(width) : null);
    setHandover(swaps && (slot === "aside" || lastSlot === "aside"));
  }

  const sideDock = useMemo<SideDock | null>(
    () =>
      aside
        ? {
            canDock: !covers,
            openId: aside.openId,
            // Still set while the slot slides out, so the panel leaving keeps its content.
            host: covers ? null : host,
            open: aside.onOpen,
            close: aside.onClose,
          }
        : null,
    [aside, covers, host],
  );
  // What either of the two needs to know of its place.
  const frame: LivePageSlot = {
    canToggleFullscreen: !covers,
    fullscreen,
    onToggleFullscreen: () => setFullscreen((value) => !value),
    onClose: close,
  };
  const swap = handoverVariants(reduce);
  const asideWidth =
    held !== null
      ? `min(${held}px, calc(100% - ${CANVAS_PANEL.siblingMin}px))`
      : `min(${ASIDE_WIDTH}px, calc(100% - ${CANVAS_PANEL.siblingMin}px))`;

  return (
    <div ref={panel.areaRef} data-slot={slot === "page" ? "document" : (slot ?? undefined)} className="group/dock relative flex min-h-0 flex-1 overflow-x-clip">
      {/* `isolate`: the chat's own layers (its sticky composer, z-40) stay
          inside it, so a canvas covering the chat paints over all of them. */}
      <div ref={chatRef} data-chat-column className="relative isolate flex min-w-0 flex-1 flex-col">
        <SideDockContext.Provider value={sideDock}>{children}</SideDockContext.Provider>
      </div>

      {/* The slot. A side panel comes and goes together with the chat's width;
          the canvas has its own entrance; a handover fades one into the other
          (`custom`). */}
      <AnimatePresence initial={false} custom={handover}>
        {asideOpen && aside ? (
          <motion.aside
            key="aside"
            ref={asideRef}
            aria-label={aside.label}
            className={cn("relative shrink-0 overflow-hidden border-l border-border/70 bg-card", LIFTED.aside)}
            style={asideStyle(asideWidth)}
            custom={handover}
            variants={asideVariants(reduce, swap.gone)}
            initial={handover ? false : "away"}
            animate="shown"
            exit="gone"
            data-testid="side-dock"
            data-handover={handover || undefined}
            data-held-width={held ?? undefined}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.defaultPrevented && aside.openId) {
                event.stopPropagation();
                aside.onClose(aside.openId);
              }
            }}
          >
            <motion.div
              ref={setHost}
              className="flex h-full min-h-0 flex-col"
              {...(handover ? { variants: swap, initial: "from", animate: "shown" } : { initial: false })}
            />
          </motion.aside>
        ) : null}

        {filled ? (
          <motion.div
            key="document"
            ref={documentRef}
            custom={handover}
            variants={{
              from: swap.from,
              shown: swap.shown,
              // Closing to nothing: gone at once, as before; a handover fades it out.
              gone: (handing: boolean) => (handing ? swap.gone : { opacity: 0, transition: { duration: 0 } }),
            }}
            initial={handover ? "from" : false}
            animate="shown"
            exit="gone"
            data-testid="canvas-dock-document"
            data-held-width={held ?? undefined}
            className={cn(
              "flex min-h-0 bg-background",
              // Opening from nothing: the canvas's own fade and slide (a handover fades instead).
              !handover && "animate-in fade-in-0 duration-300 motion-reduce:animate-none",
              covers || fullscreen
                ? "absolute inset-0 z-30"
                : cn("relative shrink-0 border-l border-border/70", LIFTED.document, !handover && "slide-in-from-right-4"),
            )}
            style={
              covers || fullscreen
                ? undefined
                : ({
                    width: panel.width,
                    ...(chatHeaderHeight ? { "--canvas-header-h": `${chatHeaderHeight}px` } : null),
                  } as CSSProperties)
            }
          >
            {covers || fullscreen ? null : (
              <div
                {...panel.separatorProps}
                className={cn(
                  "group absolute -left-1.5 top-0 z-10 flex h-full w-3 cursor-col-resize justify-center focus-visible:outline-none",
                )}
              >
                <span
                  className={cn(
                    "h-full w-px bg-transparent transition-colors duration-150 group-hover:bg-primary/50 group-focus-visible:bg-primary",
                    panel.dragging && "bg-primary",
                  )}
                />
              </div>
            )}
            <SectionBoundary label={document ? t("dock.section") : (page?.label ?? "")}>
              {document ? <LoadedCanvas {...document} compact={isPhone} {...frame} /> : page?.render(frame)}
            </SectionBoundary>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
