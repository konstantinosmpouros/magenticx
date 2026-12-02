// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AIActionBar } from "@/features/chat/components/message_parts/ActionBars";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import type { Agent, MessageOut } from "@/shared/lib/types";
import { TooltipProvider } from "@/shared/ui/tooltip";

/** An answer's action bar: Read aloud and Try again in the bar, Share in the ⋯ menu. */

const message = { id: "m1", sender: "ai", content: "Hi", created_at: new Date(0) } as MessageOut;

const renderBar = (props: Partial<Parameters<typeof AIActionBar>[0]> = {}) => {
  const handlers = { onReadAloud: vi.fn(), onRetryMessage: vi.fn(), onShareMessage: vi.fn() };
  render(
    <TooltipProvider>
      <AIActionBar
        message={message}
        copiedId={null}
        onCopy={() => {}}
        onLike={() => {}}
        onDislike={() => {}}
        {...handlers}
        {...props}
      />
    </TooltipProvider>,
  );
  return handlers;
};

const openMore = async () => {
  fireEvent.keyDown(screen.getByRole("button", { name: "More message actions" }), { key: "Enter" });
  return screen.findByRole("menu");
};

describe("the answer's action bar", () => {
  it("has Read aloud and Try again as buttons", () => {
    const { onReadAloud, onRetryMessage } = renderBar();

    fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(onReadAloud).toHaveBeenCalledWith(message);
    expect(onRetryMessage).toHaveBeenCalledWith(message);
  });

  it("turns Read aloud into Stop reading while the answer is read", () => {
    renderBar({ speakingMessageId: "m1" });
    expect(screen.getByRole("button", { name: "Stop reading" })).toBeTruthy();
  });

  it("puts Share in the ⋯ menu, and no longer Try again or Read aloud", async () => {
    const { onShareMessage } = renderBar();
    expect(screen.queryByRole("button", { name: /Share/ })).toBeNull();

    const menu = await openMore();
    expect(within(menu).queryByRole("menuitem", { name: /Try again/ })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: /Read aloud/ })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Share conversation/ }));
    expect(onShareMessage).toHaveBeenCalledWith(message);
  });

  it("disables both buttons while the answer streams", () => {
    renderBar({ isStreaming: true });
    expect((screen.getByRole("button", { name: "Read aloud" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Try again" }) as HTMLButtonElement).disabled).toBe(true);
  });

  // A class contract (happy-dom evaluates no media queries): on a phone the bar
  // keeps the desktop's 32px buttons and gaps; the 44px touch target is the
  // invisible `touch-hit` area, narrowed to button + gap so neighbours touch.
  it("keeps the desktop button size on a phone and reaches 44px with a hit area", () => {
    renderBar();
    for (const name of ["Copy", "Feedback", "Read aloud", "Try again", "More message actions"]) {
      const button = screen.getByRole("button", { name });
      expect(button.className).toMatch(/(^|\s)h-8(\s|$)/);
      expect(button.className).toMatch(/(^|\s)w-8(\s|$)/);
      expect(button.className).toContain("touch-hit");
      expect(button.className).toContain("relative");
      expect(button.className).toContain("[--touch-hit-w:34px]");
      expect(button.className).not.toMatch(/(^|\s|:)(h|w|size|min-h)-11(\s|$)/);
    }
  });
});

describe("Try again names the agent a retry goes to", () => {
  const first = { id: "a1", name: "First" } as Agent;
  const second = { id: "a2", name: "Second" } as Agent;
  const answer = { ...message, agentId: "a1" } as MessageOut;

  afterEach(() => useWorkspaceStore.setState({ agents: [], selectedAgent: "" }));

  it("says which agent when the picker holds another one", () => {
    useWorkspaceStore.setState({ agents: [first, second], selectedAgent: "a2" });
    const { onRetryMessage } = renderBar({ message: answer });

    fireEvent.click(screen.getByRole("button", { name: "Try again with Second" }));
    expect(onRetryMessage).toHaveBeenCalledWith(answer);
  });

  it("stays plain when the picker holds the answer's agent, or none", () => {
    useWorkspaceStore.setState({ agents: [first, second], selectedAgent: "a1" });
    renderBar({ message: answer });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("stays plain when the picked agent is not an active one", () => {
    useWorkspaceStore.setState({ agents: [first], selectedAgent: "gone" });
    renderBar({ message: answer });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
