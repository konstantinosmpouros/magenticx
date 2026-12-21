/**
 * Where the document canvas sits beside the chat (plan 44 §3 "Layout"): the
 * chat on the left, the document docked on the right at ~55% of the card,
 * its left edge dragged to resize (remembered on this device). Full screen
 * covers the chat; on a phone, or in a window too narrow to share, the
 * canvas always covers it. The chat stays mounted under it either way, so
 * closing the canvas finds the conversation exactly as it was.
 *
 * Without a document open this is just the chat column. The canvas itself is
 * lazy-loaded (`DocumentCanvas`) behind an error boundary, so a crash in the
 * editor never takes the chat down with it.
 *
 * The same slot holds the chat's own side panels (`SideDockContext`, e.g.
 * Deep research's details): docked at the chat's level, 420px, sliding in
 * from the right, no scrim and no focus trap. The panel renders itself into
 * the slot through a portal. Where the canvas would cover the chat (phone,
 * narrow window: the same rule) `canDock` is false and the panel is its own
 * overlay sheet instead. One thing holds the slot at a time: the parent
 * closes the canvas when a panel opens, and the panel when the canvas does.
 */
import { lazy, Suspense, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useResizablePanel } from "@/shared/hooks/useResizablePanel";
import { cn } from "@/shared/lib/utils";
import { sheetMotion } from "@/shared/lib/motion/panels";
import { SideDockContext, type SideDock } from "@/shared/lib/sideDock";
import { SectionBoundary } from "@/shared/ui/SectionBoundary";

import { useChatHeaderHeight } from "../hooks/useChatHeaderHeight";
import { CanvasSkeleton } from "./canvas_parts/CanvasStates";
import type { DocumentCanvasProps } from "./DocumentCanvas";

const DocumentCanvas = lazy(() => import("./DocumentCanvas"));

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
  const panel = useResizablePanel({ ...CANVAS_PANEL, label: t("dock.resize") });
  const [fullscreen, setFullscreen] = useState(false);
  const covers = isPhone || panel.layout === "drawer";
  const docked = Boolean(document) && !covers && !fullscreen;
  const chatRef = useRef<HTMLDivElement>(null);
  // Docked beside the chat, the canvas header takes the chat header's height,
  // so the two bottom lines meet across the split.
  const chatHeaderHeight = useChatHeaderHeight(chatRef, docked);

  const close = () => {
    setFullscreen(false);
    document?.onClose();
  };

  const reduce = useReducedMotion() ?? false;
  const [host, setHost] = useState<HTMLElement | null>(null);
  const asideOpen = Boolean(aside?.openId) && !document && !covers;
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

  return (
    <div ref={panel.areaRef} className="relative flex min-h-0 flex-1">
      {/* `isolate`: the chat's own layers (its sticky composer, z-40) stay
          inside it, so a canvas covering the chat paints over all of them. */}
      <div ref={chatRef} data-chat-column className="relative isolate flex min-w-0 flex-1 flex-col">
        <SideDockContext.Provider value={sideDock}>{children}</SideDockContext.Provider>
      </div>

      {/* A chat side panel, docked: in flow (the chat narrows at once, its reading
          place held by the parent), its content sliding in with transform. */}
      <AnimatePresence initial={false}>
        {asideOpen && aside ? (
          <motion.aside
            key="aside"
            aria-label={aside.label}
            className="relative shrink-0 overflow-hidden border-l border-border/70 bg-card"
            style={{ width: `min(${ASIDE_WIDTH}px, calc(100% - ${CANVAS_PANEL.siblingMin}px))` }}
            initial={{ opacity: 1 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 1, transition: { duration: reduce ? 0.12 : 0.22 } }}
            data-testid="side-dock"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.defaultPrevented && aside.openId) {
                event.stopPropagation();
                aside.onClose(aside.openId);
              }
            }}
          >
            <motion.div ref={setHost} className="flex h-full min-h-0 flex-col" {...slide} />
          </motion.aside>
        ) : null}
      </AnimatePresence>

      {document ? (
        <div
          className={cn(
            "flex min-h-0 bg-background animate-in fade-in-0 duration-300 motion-reduce:animate-none",
            covers || fullscreen
              ? "absolute inset-0 z-30"
              : "relative shrink-0 border-l border-border/70 slide-in-from-right-4",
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
            <Suspense fallback={<CanvasSkeleton />}>
              <DocumentCanvas
                {...document}
                onClose={close}
                compact={isPhone}
                canToggleFullscreen={!covers}
                fullscreen={fullscreen}
                onToggleFullscreen={() => setFullscreen((value) => !value)}
              />
            </Suspense>
          </SectionBoundary>
        </div>
      ) : null}
    </div>
  );
}
