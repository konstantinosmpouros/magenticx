import { useCallback, useEffect, useRef, type RefObject } from "react";

import { LivePageHereSchema } from "@/shared/lib/schemas";
import type { LivePagePlace } from "@/shared/lib/types";

import { tellPage } from "../lib/pageFrame";
import { useFrameMessage } from "./useFrameMessage";

/** A page that does not answer must not hold the user's message back. */
const PATIENCE_MS = 300;

/** Asks the page where the user is in it. Null when it does not say in time. */
export function usePageWhere(frame: RefObject<HTMLIFrameElement>): () => Promise<LivePagePlace | null> {
  const last = useRef(0);
  const waiting = useRef<{ id: number; answer: (place: LivePagePlace | null) => void } | null>(null);

  useFrameMessage(frame, LivePageHereSchema, ({ id, file, section, inView }) => {
    if (waiting.current?.id === id) waiting.current.answer({ file, section, inView });
  });
  useEffect(() => () => waiting.current?.answer(null), []);

  return useCallback(
    () =>
      new Promise((resolve) => {
        const id = ++last.current;
        const answer = (place: LivePagePlace | null) => {
          window.clearTimeout(timer);
          waiting.current = null;
          resolve(place);
        };
        const timer = window.setTimeout(() => answer(null), PATIENCE_MS);
        waiting.current = { id, answer };
        tellPage(frame, { type: "magenticx:page-where", id });
      }),
    [frame],
  );
}
