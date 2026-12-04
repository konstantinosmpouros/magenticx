// @vitest-environment happy-dom
import { render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { MESSAGE_PARAM, useMessageDeepLink } from "@/features/chat/hooks/useMessageDeepLink";

/**
 * "Open in chat" from the Artifacts page opens the conversation at the file's
 * message: `?message=<id>` scrolls the chat to it, then leaves the URL.
 */

function Chat({ loading = false }: { loading?: boolean }) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  useMessageDeepLink({ viewportRef, loading, messageCount: 2 });
  const { search } = useLocation();
  return (
    <div ref={viewportRef} data-testid="viewport">
      <div data-message-id="m1">first</div>
      <div data-message-id="m2">second</div>
      <p data-testid="search">{search}</p>
    </div>
  );
}

const renderAt = (url: string, loading = false) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/c/:id" element={<Chat loading={loading} />} />
      </Routes>
    </MemoryRouter>,
  );

describe("opening a chat at one message", () => {
  it("scrolls to the message and drops the parameter from the URL", async () => {
    const scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: scrollTo });
    Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: vi.fn() });
    renderAt(`/c/conv-1?${MESSAGE_PARAM}=m2`);
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("search").textContent).toBe(""));
  });

  it("waits for the conversation to load", async () => {
    const scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: scrollTo });
    renderAt(`/c/conv-1?${MESSAGE_PARAM}=m2`, true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scrollTo).not.toHaveBeenCalled();
    expect(screen.getByTestId("search").textContent).toBe(`?${MESSAGE_PARAM}=m2`);
  });
});
