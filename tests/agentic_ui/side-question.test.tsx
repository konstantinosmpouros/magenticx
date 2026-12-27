// @vitest-environment happy-dom
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `/btw`: the answer lives over the composer and nowhere else. A new question
 * replaces the one before (its late answer is ignored), leaving the
 * conversation forgets it, and a failure says so in the card.
 */
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  askSideQuestion: vi.fn(),
}));

import { SideAnswerCard } from "@/features/chat/components/SideAnswerCard";
import { useSideQuestion } from "@/features/chat/hooks/useSideQuestion";
import { askSideQuestion } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";

const api = vi.mocked(askSideQuestion);
const deferred = () => {
  let resolve!: (answer: string) => void;
  const promise = new Promise<string>((done) => (resolve = done));
  return { promise, resolve };
};

describe("a side question", () => {
  beforeEach(() => api.mockReset());

  it("replaces the one before, ignores its late answer, and goes with the conversation", async () => {
    const [first, second] = [deferred(), deferred()];
    api.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result, rerender } = renderHook(({ id }) => useSideQuestion("u1", id, "m1"), { initialProps: { id: "c1" } });
    act(() => void result.current.ask("m1", "one?"));
    act(() => void result.current.ask("m1", "two?"));
    expect(api.mock.calls[0][3]?.aborted).toBe(true);
    await act(async () => second.resolve("Two."));
    await act(async () => first.resolve("One."));
    expect(result.current.current).toEqual({ question: "two?", answer: "Two.", error: null });
    rerender({ id: "c2" });
    expect(result.current.current).toBeNull();
  });

  it("says a failure and a limit in the card", async () => {
    const { result } = renderHook(() => useSideQuestion("u1", "c1", "m1"));
    api.mockRejectedValueOnce(new ApiError("x", { status: 502 }));
    await act(async () => result.current.ask("m1", "?"));
    expect(result.current.current?.error).toMatch(/Could not answer/);
    api.mockRejectedValueOnce(new ApiError("x", { status: 429 }));
    await act(async () => result.current.ask("m1", "?"));
    expect(result.current.current?.error).toMatch(/Too many questions/);
  });

  it("goes when the conversation goes on, unless its answer is still awaited", async () => {
    const answer = deferred();
    api.mockReturnValueOnce(answer.promise);
    const { result, rerender } = renderHook(({ leaf }) => useSideQuestion("u1", "c1", leaf), { initialProps: { leaf: "m1" } });
    act(() => void result.current.ask("m1", "?"));
    rerender({ leaf: "m2" });
    act(() => result.current.dismissAnswered());
    await act(async () => answer.resolve("Yes."));
    expect(result.current.current?.answer).toBe("Yes.");
    rerender({ leaf: "m3" });
    expect(result.current.current).toBeNull();
  });

  it("shows the question, then the answer as markdown, and closes", () => {
    const onClose = vi.fn();
    const { rerender } = render(<SideAnswerCard side={{ question: "Where?", answer: null, error: null }} onClose={onClose} />);
    expect(screen.getByText("Where?")).toBeTruthy();
    rerender(<SideAnswerCard side={{ question: "Where?", answer: "In **Crete**", error: null }} onClose={onClose} />);
    expect(screen.getByText("Crete").tagName).toBe("STRONG");
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close the answer" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    // Escape too, unless something nearer took the key.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    const taken = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    taken.preventDefault();
    document.body.dispatchEvent(taken);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
