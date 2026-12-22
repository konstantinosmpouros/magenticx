/**
 * The document canvas's own chunk (`DocumentCanvas`, ~370 kB with its
 * editor), loaded apart from the chat (plan 45) — but never by suspending.
 *
 * Why not `React.lazy`: the canvas opens from a URL change (`?doc=`), and
 * React Router runs every navigation as a transition. A lazy component that
 * suspends inside a transition holds the whole change back — the old screen
 * stays up and nothing below the boundary mounts — until React gets to retry
 * it. Right after a long run (its events still being folded, the chat
 * re-rendering every frame) that retry could wait indefinitely: the chunk
 * arrived, but the canvas never mounted and never asked for its document
 * until a reload. So the dock renders the skeleton itself while the chunk
 * loads (`useDocumentCanvas`), in the same commit as the click, and the
 * chunk is warmed while the browser is idle, before anyone clicks.
 *
 * Written here because neither React nor the router has a non-suspending
 * lazy loader.
 */
import { useEffect, useState, type ComponentType } from "react";

import type { DocumentCanvasProps } from "./DocumentCanvas";

type CanvasComponent = ComponentType<DocumentCanvasProps>;

let loading: Promise<CanvasComponent> | null = null;
let loaded: CanvasComponent | null = null;

/** Loads the canvas chunk once (a failed load is tried again next time). */
export function loadDocumentCanvas(): Promise<CanvasComponent> {
  loading ??= import("./DocumentCanvas").then(
    (module) => (loaded = module.default),
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

/**
 * The canvas component, or null while its chunk loads. A failed load is
 * thrown on render, for the section's error boundary (its Try again mounts
 * this again, which loads again).
 */
export function useDocumentCanvas(): CanvasComponent | null {
  const [component, setComponent] = useState<CanvasComponent | null>(() => loaded);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  useEffect(() => {
    if (component) return undefined;
    let live = true;
    loadDocumentCanvas().then(
      (next) => live && setComponent(() => next),
      (error: unknown) => live && setFailure({ error }),
    );
    return () => {
      live = false;
    };
  }, [component]);
  if (failure) throw failure.error;
  return component;
}

/** Warms the chunk once the browser is idle, so Open finds the canvas ready. */
export function useWarmDocumentCanvas(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || loaded) return undefined;
    const warm = () => void loadDocumentCanvas().catch(() => undefined);
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warm, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(warm, 1500);
    return () => window.clearTimeout(id);
  }, [enabled]);
}
