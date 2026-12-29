/**
 * Where the document canvas sits beside the chat (plan 44 §3 "Layout"): the
 * chat on the left, the document docked on the right at ~55% of the card,
 * its left edge dragged to resize (remembered on this device). Full screen
 * covers the chat; on a phone, or in a window too narrow to share, the
 * canvas always covers it. The chat stays mounted under it either way, so
 * closing the canvas finds the conversation exactly as it was.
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
 * Opening the slot from nothing slides its content in; closing it slides it
 * out. Handing the slot from the canvas to a panel or back is one step: the
 * slot keeps its width (the newcomer takes the room the other had, until the
 * slot closes or the user drags its edge), so the chat neither reflows nor
 * scrolls, and only the content changes — the leaving one lifted out of the
 * flow and fading, the arriving one fading in with a small shift (opacity
 * only under reduced motion).
 */
import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion, type TargetAndTransition } from "framer-motion";

import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useResizablePanel } from "@/shared/hooks/useResizablePanel";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER, EASE_EXIT, sheetMotion } from "@/shared/lib/motion/panels";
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

/** The side panel holding the slot instead of a document (owned by the parent, like the document). */
export type CanvasDockAside = {
  openId: string | null;
  label: string;
  onOpen: (id: string, anchor?: HTMLElement | null) => void;
  onClose: (id: string) => void;
};

/** A docked side panel's width: the canvas's narrowest, so the same room rule holds. */
const ASIDE_WIDTH = 420;

/** What holds the docked slot beside the chat. */
type Slot = "document" | "aside" | null;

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
  aside = null,
  children,
}: {
  /** The open document, or null for the chat alone. */
  document: CanvasDockDocument | null;
  /** The chat's side panels; null where there are none (a share). */
  aside?: CanvasDockAside | null;
  /** The chat column. */
  children: ReactNode;
}) {
  const { t } = useTranslation("canvas");
  const isPhone = useIsMobile();
  // The width the slot keeps when it changes hands (px), until it closes or is dragged.
  const [held, setHeld] = useState<number | null>(null);
  const panel = useResizablePanel({
    ...CANVAS_PANEL,
    label: t("dock.resize"),
    heldWidth: held,
    onResize: () => setHeld(null),
  });
  const [fullscreen, setFullscreen] = useState(false);
  const covers = isPhone || panel.layout === "drawer";
  const docked = Boolean(document) && !covers && !fullscreen;
  const chatRef = useRef<HTMLDivElement>(null);
  // Docked beside the chat, the canvas header takes the chat header's height,
  // so the two rows of buttons line up across the split.
  const chatHeaderHeight = useChatHeaderHeight(chatRef, docked);
  // A chat with a canvas warms its chunk while idle: Open then has nothing to wait for.
  useWarmDocumentCanvas(aside !== null);

  const close = () => {
    setFullscreen(false);
    document?.onClose();
  };

  const reduce = useReducedMotion() ?? false;
  const [host, setHost] = useState<HTMLElement | null>(null);
  const asideOpen = Boolean(aside?.openId) && !document && !covers;

  // Who holds the slot, and the width it had the moment it changes hands.
  // Set during render (React's "adjust state on a prop change"), so the
  // newcomer's very first frame already has the old width: no reflow at all.
  const slot: Slot = docked ? "document" : asideOpen ? "aside" : null;
  const [lastSlot, setLastSlot] = useState<Slot>(slot);
  const asideRef = useRef<HTMLElement>(null);
  const documentRef = useRef<HTMLDivElement>(null);
  if (slot !== lastSlot) {
    const leaving = lastSlot === "aside" ? asideRef.current : lastSlot === "document" ? documentRef.current : null;
    setLastSlot(slot);
    const width = lastSlot !== null && slot !== null ? (leaving?.getBoundingClientRect().width ?? 0) : 0;
    setHeld(width > 0 ? Math.round(width) : null);
  }
  const handover = held !== null;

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
  const slide = sheetMotion("right", reduce).content;
  const swap = handoverVariants(reduce);
  const asideWidth =
    held !== null
      ? `min(${held}px, calc(100% - ${CANVAS_PANEL.siblingMin}px))`
      : `min(${ASIDE_WIDTH}px, calc(100% - ${CANVAS_PANEL.siblingMin}px))`;

  return (
    <div ref={panel.areaRef} className="relative flex min-h-0 flex-1">
      {/* `isolate`: the chat's own layers (its sticky composer, z-40) stay
          inside it, so a canvas covering the chat paints over all of them. */}
      <div ref={chatRef} data-chat-column className="relative isolate flex min-w-0 flex-1 flex-col">
        <SideDockContext.Provider value={sideDock}>{children}</SideDockContext.Provider>
      </div>

      {/* The slot. `popLayout`: content leaving the slot is lifted out of the
          flow where it stood, so what arrives takes the room at once. A side
          panel slides in and out with transform; the canvas has its own
          entrance; a handover fades one into the other (`custom`). */}
      <AnimatePresence initial={false} mode="popLayout" custom={handover}>
        {asideOpen && aside ? (
          <motion.aside
            key="aside"
            ref={asideRef}
            aria-label={aside.label}
            className="relative shrink-0 overflow-hidden border-l border-border/70 bg-card"
            style={{ width: asideWidth }}
            custom={handover}
            variants={{
              shown: { opacity: 1 },
              // Closing to nothing: the panel stays while its content slides out.
              gone: (handing: boolean) =>
                handing ? swap.gone : { opacity: 1, transition: { duration: reduce ? 0.12 : 0.22 } },
            }}
            initial={false}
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
              {...(handover
                ? { variants: swap, initial: "from", animate: "shown", exit: slide.exit }
                : slide)}
            />
          </motion.aside>
        ) : null}

        {document ? (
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
                : cn("relative shrink-0 border-l border-border/70", !handover && "slide-in-from-right-4"),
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
            <SectionBoundary label={t("dock.section")}>
              <LoadedCanvas
                {...document}
                onClose={close}
                compact={isPhone}
                canToggleFullscreen={!covers}
                fullscreen={fullscreen}
                onToggleFullscreen={() => setFullscreen((value) => !value)}
              />
            </SectionBoundary>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
