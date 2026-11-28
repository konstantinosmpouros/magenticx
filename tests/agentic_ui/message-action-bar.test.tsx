// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AIActionBar } from "@/features/chat/components/message_parts/ActionBars";
import type { MessageOut } from "@/shared/lib/types";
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
});
