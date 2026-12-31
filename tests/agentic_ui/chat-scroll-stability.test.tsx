// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import ChatBody from "@/features/chat/components/ChatBody";
import { keepInView } from "@/features/chat/lib/keepInView";
import { leftHighByMoreRoom, spotWithContent, streamScrollTarget } from "@/features/chat/lib/streamScroll";
import { createTimeline } from "@/features/inference/timeline";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { MessageOut } from "@/shared/lib/types";

/**
 * The chat's scroll position belongs to the reader. Only their own input (a
 * wheel, a touch, a scroll key, the scrollbar) detaches the view from a
 * streaming answer: a scroll the layout caused — content shrinking under the
 * view and the browser clamping it, another feature holding a spot, an
 * over-scroll bounce — must never read as "the reader scrolled up", which
 * stopped the follow for the rest of the run.
 */

afterEach(cleanup);

const noop = () => undefined;
const Icon = (() => null) as never;
const msg = (id: string, sender: "user" | "ai", parent: string | null): MessageOut =>
  ({ id, sender, content: sender === "user" ? "Question" : "", created_at: new Date(0), attachments: [], parentMessageId: parent }) as unknown as MessageOut;

function renderStreaming() {
  const endRef = { current: null as HTMLDivElement | null };
  const view = render(
    <MemoryRouter>
      <TooltipProvider>
        <ChatBody
          messages={[msg("u1", "user", null), msg("a1", "ai", "u1")]}
          loadingConversation={false}
          expandedThinking={{}}
          isImageFile={() => false}
          onDownloadAttachment={noop}
          onPreviewAttachment={noop}
          onImageClick={noop}
          onToggleThinking={noop}
          copiedId={null}
          onCopy={noop}
          onLike={noop}
          onDislike={noop}
          stickyUserBarId={null}
          onFlashUserActionBar={noop}
          thinkingState={null}
          activeRunAssistantMessageId="a1"
          messagesEndRef={endRef as never}
          AgentIcon={Icon}
          isStreaming
          liveTimeline={createTimeline()}
          scrollResetKey="c1"
        />
      </TooltipProvider>
    </MemoryRouter>,
  );
  const viewport = view.container.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]")!;
  // A scroller with room to move: 2000px of content in a 500px view.
  let top = 1500;
  Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => 2000 });
  Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => 500 });
  Object.defineProperty(viewport, "scrollTop", { configurable: true, get: () => top, set: (v: number) => (top = v) });
  const scrollTo = (value: number) => {
    top = value;
    fireEvent.scroll(viewport);
  };
  // Where the view is before the test's move (the chat reads direction from it).
  act(() => scrollTo(1500));
  return { viewport, scrollTo };
}

describe("the chat's follow of a streaming answer", () => {
  it("is not detached by a scroll the layout caused", () => {
    const { viewport, scrollTo } = renderStreaming();
    expect(viewport.dataset.follow).toBe("true");
    // Content shrank under the view and the browser clamped it 120px up: no input.
    act(() => scrollTo(1380));
    expect(viewport.dataset.follow).toBe("true");
  });

  it("is detached by the reader's wheel, a scroll key, or the scrollbar", () => {
    const wheel = renderStreaming();
    act(() => {
      fireEvent.wheel(wheel.viewport, { deltaY: -40 });
    });
    expect(wheel.viewport.dataset.follow).toBeUndefined();
    cleanup();

    const keys = renderStreaming();
    act(() => {
      fireEvent.keyDown(window, { key: "PageUp" });
      keys.scrollTo(1100);
    });
    expect(keys.viewport.dataset.follow).toBeUndefined();
    cleanup();

    const bar = renderStreaming();
    act(() => {
      fireEvent.pointerDown(bar.viewport);
      bar.scrollTo(1200);
    });
    expect(bar.viewport.dataset.follow).toBeUndefined();
  });

  it("ignores an over-scroll bounce past either end", () => {
    const { viewport, scrollTo } = renderStreaming();
    act(() => {
      fireEvent.pointerDown(viewport);
      scrollTo(-30);
    });
    expect(viewport.dataset.follow).toBe("true");
  });

  it("keeps the chat's edges still (no over-scroll chaining or bounce)", () => {
    const { viewport } = renderStreaming();
    expect(viewport.className).toContain("overscroll-y-none");
  });
});

describe("the view when the conversation shrinks", () => {
  it("is held while some of the conversation is still in it", () => {
    expect(spotWithContent(1500, 1700, 500)).toBe(1500);
  });

  it("goes to the newest line when nothing is left in it", () => {
    // The steps of an answer folded away: 2000px became 1400, the view stood at 1500.
    expect(spotWithContent(1500, 1400, 500)).toBe(948);
    const { target } = streamScrollTarget({
      viewportHeight: 500, scrollTop: 1500, heading: 1500, contentBottom: 1400, anchorTop: null, hold: true,
    });
    expect(target).toBe(948);
    // A conversation shorter than the view starts at its top.
    expect(spotWithContent(400, 300, 500)).toBe(0);
  });
});

describe("the view when the questions panel closes", () => {
  const closed = { viewportHeight: 760, previousHeight: 320, scrollTop: 600, contentBottom: 905 };
  it("comes back when the newest content was left high over an empty page", () => {
    expect(leftHighByMoreRoom(closed)).toBe(true);
  });
  it("stays when the room grew only a little, or shrank", () => {
    expect(leftHighByMoreRoom({ ...closed, previousHeight: 610, contentBottom: 1200 })).toBe(false);
    expect(leftHighByMoreRoom({ ...closed, viewportHeight: 320, previousHeight: 760, contentBottom: 700 })).toBe(false);
  });
});

describe("keepInView while the chat follows a stream", () => {
  it("stands down: the follow owns the view", async () => {
    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    scroller.dataset.follow = "true";
    Object.defineProperty(scroller, "scrollHeight", { value: 2000 });
    Object.defineProperty(scroller, "clientHeight", { value: 500 });
    const anchor = document.createElement("button");
    scroller.appendChild(anchor);
    document.body.appendChild(scroller);
    let top = 300;
    vi.spyOn(anchor, "getBoundingClientRect").mockImplementation(() => ({ top, bottom: top + 40 }) as DOMRect);
    keepInView(anchor, () => {
      top = 420;
    });
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(scroller.scrollTop).toBe(0);
    scroller.remove();
  });
});
