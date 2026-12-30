/**
 * Keep an element where it is on screen across a layout change (plan 44):
 * opening the canvas narrows the chat column, every message above re-wraps,
 * and the chat would land somewhere else than where the user clicked. This
 * notes the clicked element's place, runs the change, then — for the next
 * frames, while the dock slides in and the column settles — scrolls the
 * chat's scroller by however far the element moved, so it stays put.
 *
 * The user scrolling (wheel, touch, keys) ends it at once: their scroll wins. So
 * does the chat following a streaming run (`data-follow` on the scroller): the
 * reader pinned to the newest line wants that line in view, and two writers
 * moving the view at once read as the chat jumping up and down.
 */

/** How long the column takes to settle (the dock's 300 ms slide-in, with margin). */
const SETTLE_MS = 700;

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight)
      return node;
  }
  return null;
}

export function keepInView(anchor: HTMLElement | null | undefined, change: () => void): void {
  const scroller = anchor ? scrollParent(anchor) : null;
  if (!anchor || !scroller) {
    change();
    return;
  }
  const top = anchor.getBoundingClientRect().top;
  change();

  let stopped = false;
  const stop = () => {
    stopped = true;
    scroller.removeEventListener("wheel", stop);
    scroller.removeEventListener("touchstart", stop);
    scroller.removeEventListener("keydown", stop);
    resized.disconnect();
  };
  scroller.addEventListener("wheel", stop, { passive: true });
  scroller.addEventListener("touchstart", stop, { passive: true });
  scroller.addEventListener("keydown", stop);

  const start = performance.now();
  const hold = () => {
    const moved = anchor.getBoundingClientRect().top - top;
    if (Math.abs(moved) >= 1) scroller.scrollTop += moved;
  };
  // While the column's width moves, every frame re-wraps it. The observer runs
  // after that layout and before the paint, so a frame is never seen displaced.
  const resized = new ResizeObserver(() => {
    if (!stopped && anchor.isConnected && scroller.dataset.follow !== "true") hold();
  });
  resized.observe(scroller);
  if (scroller.firstElementChild) resized.observe(scroller.firstElementChild);

  const step = () => {
    if (stopped || !anchor.isConnected || scroller.dataset.follow === "true") return stop();
    hold();
    if (performance.now() - start < SETTLE_MS) requestAnimationFrame(step);
    else stop();
  };
  requestAnimationFrame(step);
}

/**
 * What the reader is looking at inside `root`: the smallest block at the top
 * of the chat's visible area (a paragraph, a list item, a card), falling back
 * to the first message whose bottom is still on screen. A side panel closing
 * has no clicked element to hold; this is the one to keep in place instead,
 * so the line being read stays put while the column widens and re-wraps.
 */
export function readingAnchor(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null;
  const messages = Array.from(root.querySelectorAll<HTMLElement>("[data-message-id]"));
  const scroller = messages[0] ? scrollParent(messages[0]) : null;
  if (!scroller) return null;
  const view = scroller.getBoundingClientRect();
  const message = messages.find((el) => el.getBoundingClientRect().bottom > view.top + 1) ?? null;
  if (!message) return null;
  // A block inside it, just under the top edge: a long message's top can be
  // far above the view, and re-wrapping moves the line being read inside it.
  const blocks = message.querySelectorAll<HTMLElement>("p, li, h1, h2, h3, h4, pre, table, blockquote, [data-testid]");
  for (const block of Array.from(blocks)) {
    const rect = block.getBoundingClientRect();
    if (rect.top >= view.top && rect.height > 0 && rect.height < view.height) return block;
  }
  return message;
}
