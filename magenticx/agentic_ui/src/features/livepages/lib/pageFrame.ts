/** Talking with the frame of an open page. Its code is the agent's: it is told little, and believed less. */
import type { RefObject } from "react";

type ToPage =
  | { type: "magenticx:page-pick"; on: boolean }
  | { type: "magenticx:page-keep" }
  | { type: "magenticx:page-clear" }
  | { type: "magenticx:page-where"; id: number };

/** Sends the page's script a message. The frame has no origin to name; nothing in these is private. */
export function tellPage(frame: RefObject<HTMLIFrameElement>, message: ToPage): void {
  frame.current?.contentWindow?.postMessage(message, "*");
}

/**
 * Whether the user has just pressed something, so what a page sends can come
 * from them. A press inside a frame counts for the app around it too; older
 * browsers cannot tell, and there it is taken as a yes.
 */
export const userJustPressed = (): boolean => navigator.userActivation?.isActive ?? true;
