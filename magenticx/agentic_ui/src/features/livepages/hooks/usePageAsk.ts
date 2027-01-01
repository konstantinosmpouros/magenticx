import { useEffect, useRef, useState } from "react";

import type { LivePageAskControl, LivePageVersion, PageAskRef } from "@/shared/lib/types";

/** An answer that began and ended before this view saw it going ends the wait anyway. */
const UNSEEN_RUN_MS = 5000;

/**
 * A request from the ask bar, from its send to the end of the answer: `working`
 * while the agent is at it, and the page's new version opens by itself. Only
 * this request's: a version made by a later message of the chat stays where it
 * is, and so does a reader who has gone to another page meanwhile.
 */
export function usePageAsk({
  control,
  page,
  versions,
  onSelectVersion,
}: {
  control: LivePageAskControl | null;
  page: LivePageVersion | null;
  versions: readonly LivePageVersion[];
  onSelectVersion: (versionId: string) => void;
}) {
  const runActive = control?.runActive ?? false;
  const [phase, setPhase] = useState<"sending" | "running" | null>(null);
  const sawRun = useRef(false);
  /** The page asked about and its newest version so far. It outlives the answer, whose version may arrive last. */
  const awaited = useRef<{ folder: string; version: number } | null>(null);

  const send = async (words: string, about: () => Promise<PageAskRef>): Promise<boolean> => {
    if (!control || !page || phase) return false;
    sawRun.current = false;
    awaited.current = {
      folder: page.folder,
      version: Math.max(...versions.filter((one) => one.folder === page.folder).map((one) => one.version), page.version),
    };
    setPhase("sending");
    const started = await control.send(words, await about());
    if (!started) awaited.current = null;
    setPhase(started ? "running" : null);
    return started;
  };

  useEffect(() => {
    if (runActive) {
      if (phase) sawRun.current = true;
      // Another message's answer: what it makes is not this request's.
      else awaited.current = null;
      return;
    }
    if (phase !== "running") return;
    if (sawRun.current) {
      setPhase(null);
      return;
    }
    const timer = window.setTimeout(() => setPhase(null), UNSEEN_RUN_MS);
    return () => window.clearTimeout(timer);
  }, [phase, runActive]);

  const folder = page?.folder ?? null;
  useEffect(() => {
    const wanted = awaited.current;
    if (!wanted || wanted.folder !== folder) return;
    const made = versions
      .filter((one) => one.folder === wanted.folder && one.version > wanted.version)
      .sort((a, b) => b.version - a.version)[0];
    if (!made) return;
    awaited.current = { folder: made.folder, version: made.version };
    onSelectVersion(made.versionId);
  }, [versions, folder, onSelectVersion]);

  return { working: phase !== null, send };
}
