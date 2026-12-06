// @vitest-environment happy-dom
import { render, screen, waitFor } from "@testing-library/react";
import { useMemo, useRef, useState } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { useBranchingHandlers } from "@/features/chat/handlers/messages";
import { MESSAGE_PARAM, useMessageDeepLink } from "@/features/chat/hooks/useMessageDeepLink";
import type { MessageOut } from "@/shared/lib/types";

/**
 * "Open in chat" from the Artifacts page opens the conversation at the file's
 * message: `?message=<id>` scrolls the chat to it, then leaves the URL. When
 * a retry or an edit forked the conversation, the branch holding the message
 * is selected first, so the chat shows the answer the file came from.
 *
 * Tree: u1 -> a1 (first answer) and a1b (a retry, a sibling of a1).
 */
const msg = (id: string, parentMessageId: string | null) =>
  ({ id, parentMessageId, sender: id.startsWith("u") ? "user" : "ai", content: id }) as unknown as MessageOut;
const MESSAGES = [msg("u1", null), msg("a1", "u1"), msg("a1b", "u1")];

function Chat({ loading = false }: { loading?: boolean }) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [branchSelections, setBranchSelections] = useState<Record<string, number>>({});
  const messages = useMemo(() => MESSAGES, []);
  const { activeMessages, branchChildrenMap, handleBranchSelectionChange } = useBranchingHandlers({
    messages,
    branchSelections,
    setBranchSelections,
  });
  useMessageDeepLink({
    viewportRef,
    loading,
    messages: activeMessages,
    branchChildrenMap,
    onSelectBranch: handleBranchSelectionChange,
  });
  const { search } = useLocation();
  return (
    <div ref={viewportRef} data-testid="viewport">
      {activeMessages.map((message) => (
        <div key={message.id} data-message-id={message.id}>
          {message.id}
        </div>
      ))}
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

const stubScroll = () => {
  const scrollTo = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: scrollTo });
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: vi.fn() });
  return scrollTo;
};

describe("opening a chat at one message", () => {
  it("scrolls to the message and drops the parameter from the URL", async () => {
    const scrollTo = stubScroll();
    renderAt(`/c/conv-1?${MESSAGE_PARAM}=a1`);
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("search").textContent).toBe(""));
  });

  it("switches to the branch that holds a message a retry forked away", async () => {
    const scrollTo = stubScroll();
    renderAt(`/c/conv-1?${MESSAGE_PARAM}=a1b`);
    // The default branch shows a1; the file's message is its sibling a1b.
    await waitFor(() => expect(screen.queryByText("a1b")).not.toBeNull());
    expect(screen.queryByText("a1")).toBeNull();
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("search").textContent).toBe(""));
  });

  it("leaves the chat where it is for a message in no branch", async () => {
    const scrollTo = stubScroll();
    renderAt(`/c/conv-1?${MESSAGE_PARAM}=gone`);
    await waitFor(() => expect(screen.getByTestId("search").textContent).toBe(""));
    expect(scrollTo).not.toHaveBeenCalled();
    expect(screen.getByText("a1")).not.toBeNull();
  });

  it("waits for the conversation to load", async () => {
    const scrollTo = stubScroll();
    renderAt(`/c/conv-1?${MESSAGE_PARAM}=a1`, true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scrollTo).not.toHaveBeenCalled();
    expect(screen.getByTestId("search").textContent).toBe(`?${MESSAGE_PARAM}=a1`);
  });
});
