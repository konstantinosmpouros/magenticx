import type { MessageOut } from "@/shared/lib/types";

// The pure geometry of ChatBody's "keep the stream in view" scrolling, apart
// from the component so the rules can be tested without a layout engine.

/**
 * How far the conversation runs up behind the chat header, where it fades out
 * (`ChatHeader`'s gradient, ChatView's region, which carries it as `md:-mt-5`).
 * What the chat brings to its top is kept this much lower, clear of the fade.
 */
export const HEADER_UNDERLAP = 20;

// Gap kept above the question while it sits anchored at the top during streaming.
const SCROLL_PADDING_TOP = 24;
// Gap kept below the newest line so it never butts against the composer.
const BOTTOM_BREATHING_ROOM = 48;
// With less of the conversation than this left in it, a view shows nothing worth holding.
const LEAST_IN_VIEW = 96;

/**
 * `spot`, unless the conversation has shrunk to above it: the steps of an answer
 * a sub-agent's result continues fold away all at once, and a view held where it
 * was would show an empty page. Then the newest line sits at the bottom instead.
 */
export function spotWithContent(spot: number, contentBottom: number, viewportHeight: number): number {
  return contentBottom - spot >= LEAST_IN_VIEW
    ? spot
    : Math.max(0, contentBottom + BOTTOM_BREATHING_ROOM - viewportHeight);
}

/**
 * Where the view should sit while a reply streams, and how much room the spacer
 * below the content must add (all in scroll coordinates). The question is held
 * near the top while the answer is short; once the newest line would reach the
 * bottom edge the view rides the bottom instead, with breathing room. The two
 * meet without a step, so the hand-off is seamless.
 *
 * `heading` is where the view is going (where it is, at rest). With no question
 * to anchor yet (a retry, before its reply exists) the view stays there. With
 * `hold` (the per-token follow) it never moves back up from there either — the
 * user may have scrolled to the very bottom, into the spacer. A spot the
 * conversation has shrunk away from is not held (`spotWithContent`).
 *
 * The spacer keeps both the target and the view's current spot (`scrollTop`)
 * reachable: shortening the page under the view made the browser clamp it up a
 * step — a jump the motion could not smooth, and that read as the user
 * scrolling. A later follow relaxes it once the view has moved.
 */
export function streamScrollTarget(m: {
  viewportHeight: number;
  scrollTop: number;
  heading: number;
  contentBottom: number;
  anchorTop: number | null;
  hold?: boolean;
}) {
  const heading = spotWithContent(m.heading, m.contentBottom, m.viewportHeight);
  const target =
    m.anchorTop === null
      ? Math.max(0, heading)
      : Math.max(
          0,
          m.anchorTop - SCROLL_PADDING_TOP,
          m.contentBottom + BOTTOM_BREATHING_ROOM - m.viewportHeight,
          m.hold ? heading : 0,
        );
  const lowest = Math.max(target, m.scrollTop);
  return {
    target,
    spacer: Math.max(BOTTOM_BREATHING_ROOM, lowest + m.viewportHeight - m.contentBottom),
  };
}

/**
 * Whether the view should come back up while a reply streams, now that the room
 * under the header grew: the questions panel took most of the height and closed,
 * so what was the bottom of a short view is the top of a tall one, with an empty
 * page under it. A little more room (an approval card leaving) moves nothing.
 */
export function leftHighByMoreRoom(m: {
  viewportHeight: number;
  previousHeight: number;
  scrollTop: number;
  contentBottom: number;
}): boolean {
  return m.viewportHeight > m.previousHeight && m.contentBottom - m.scrollTop < m.viewportHeight / 2;
}

/**
 * The question the streaming reply answers — the turn the view anchors to. Only a
 * LIVE turn counts: the optimistic echo (the user's own message, which is last
 * the moment they send, before the run exists), or the parent of the reply being
 * written when that reply is the newest message. A stale thinking state from the
 * previous turn must not name the previous question, or the view would first head
 * there and then turn around.
 */
export function findStreamAnchor(
  messages: MessageOut[],
  liveReplyId: string | null,
): string | null {
  const last = messages[messages.length - 1];
  if (!last) return null;
  if (last.sender === "user") return last.id;
  if (liveReplyId && last.id === liveReplyId) return last.parentMessageId ?? last.id;
  return null;
}
