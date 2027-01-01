import { useEffect, useRef, type RefObject } from "react";
import type { z } from "zod";

/**
 * Hears one kind of message from a page's frame. The page is someone's code, so
 * only this very frame is heard (the sender's window is the check: a sandboxed
 * frame has no origin to compare) and only what the schema accepts.
 */
export function useFrameMessage<Schema extends z.ZodType>(
  frame: RefObject<HTMLIFrameElement>,
  schema: Schema,
  handler: (message: z.output<Schema>) => void,
): void {
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const sender = frame.current?.contentWindow;
      if (!sender || event.source !== sender) return;
      const message = schema.safeParse(event.data);
      if (message.success) latest.current(message.data);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frame, schema]);
}
