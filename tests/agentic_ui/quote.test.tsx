// @vitest-environment happy-dom
/**
 * Asking about a part of an answer: how the passage is read from the page, how
 * it travels in the message, and how the message shows it. And the link that
 * opens a prepared chat, which fills the composer and sends nothing.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("katex/dist/katex.min.css", () => ({}));

import { AnswerSelectionBar } from "@/features/chat/components/AnswerSelectionBar";
import { MessageContent } from "@/features/chat/components/message_parts/Content";
import { usePreparedChat } from "@/features/chat/hooks/usePreparedChat";
import { createInferenceHandlers } from "@/features/inference/inference";
import { quoteEnds, quotedText, splitQuote, withQuote } from "@/shared/lib/quote";
import type { Agent, ConversationDetail, MessageOut } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  useWorkspaceStore.setState({ quote: null, currentConversation: null });
});

const selectAll = (element: Element): Range => {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range;
};

describe("the quoted text", () => {
  it("is what the answer says: a line to a paragraph or item, without pills and buttons", () => {
    const answer = document.createElement("div");
    answer.innerHTML =
      '<p>Lisbon is <b>mild</b><span data-citation="">ipma.pt</span>.</p><ul><li>May</li><li>June</li></ul>' +
      "<button>Copy</button><pre><code>a  =  1\nb</code></pre>";
    expect(quotedText(selectAll(answer))).toBe("Lisbon is mild.\n- May\n- June\na  =  1\nb");
  });

  it("goes in front of the question and comes back out of the message", () => {
    const sent = withQuote("one\n\ntwo", "Why?");
    expect(sent).toBe("> one\n>\n> two\n\nWhy?");
    expect(splitQuote(sent)).toEqual({ quote: "one\n\ntwo", text: "Why?" });
    expect(splitQuote("Why > that?")).toEqual({ quote: null, text: "Why > that?" });
    expect(splitQuote("> only")).toEqual({ quote: "only", text: "" });
    expect(withQuote(null, "Why?")).toBe("Why?");
  });

  it("is told by its start and its end when it is long, cut between words", () => {
    expect(quoteEnds("short enough", 6, 6)).toBe("short enough");
    expect(quoteEnds("one two three four five six", 9, 9)).toBe("one two …… five six");
    const huge = `${"first ".repeat(900)}middle ${"last ".repeat(900)}`.trim();
    const answer = document.createElement("div");
    answer.innerHTML = `<p>${huge}</p>`;
    const sent = quotedText(selectAll(answer));
    expect(sent.length).toBeLessThan(2010);
    expect(sent).toMatch(/^first .* …… .*last$/);
    const message = { id: "m", sender: "user", content: withQuote(sent, "Why?") } as MessageOut;
    const { container } = render(<MessageContent message={message} isEditing={false} />);
    expect(container.querySelector("[data-quote]")!.textContent!.length).toBeLessThan(190);
    expect(container.querySelector("[data-quote] button")).toBeNull();
  });

  it("stands marked over the question in the user's message, never in an answer", () => {
    const message = (sender: "user" | "ai") => ({ id: "m", sender, content: "> mild\n\nWhy?" }) as MessageOut;
    const { container, rerender } = render(<MessageContent message={message("user")} isEditing={false} />);
    expect(container.querySelector("[data-quote]")?.textContent).toBe("mild");
    expect(container.textContent).toContain("Why?");
    rerender(<MessageContent message={message("ai")} isEditing={false} />);
    expect(container.querySelector("[data-quote]")).toBeNull();
  });
});

describe("editing a message with a quote", () => {
  it("keeps the quote over the text, and lets go of it with the ×", () => {
    const message = { id: "m", sender: "user", content: "> mild\n\nWhy?" } as MessageOut;
    const change = vi.fn();
    const editor = (draft: string) => (
      <MessageContent message={message} isEditing editingDraft={draft} onChangeEditDraft={change} />
    );
    const { container, rerender } = render(editor(message.content!));
    const box = screen.getByRole<HTMLTextAreaElement>("textbox");
    expect(box.value).toBe("Why?");
    fireEvent.change(box, { target: { value: "When?" } });
    expect(change).toHaveBeenLastCalledWith("> mild\n\nWhen?");
    fireEvent.click(screen.getByRole("button", { name: "Remove the quote" }));
    expect(change).toHaveBeenLastCalledWith("Why?");
    rerender(editor("> mine"));
    expect(container.querySelector("[data-quote]")).toBeNull();
    expect(box.value).toBe("> mine");
  });
});

describe("the bar over a selection", () => {
  const show = async (conversation: Partial<ConversationDetail>, from = "#text", to = from) => {
    const view = document.createElement("div");
    view.innerHTML =
      '<div data-message-id="a"><div class="chat-markdown" id="text">Mild winters</div></div>' +
      '<div data-message-id="b"><div class="chat-markdown" id="other">Hot summers</div></div>' +
      '<div data-message-id="u"><div class="chat-user-bubble"><div class="chat-markdown" id="mine">When?</div></div></div>';
    document.body.append(view);
    useWorkspaceStore.setState({ currentConversation: conversation as ConversationDetail });
    // Without a layout the bar has nowhere to stand and stays invisible: found by its text.
    render(<AnswerSelectionBar viewportRef={{ current: view }} topInset={0} />);
    await act(async () => {
      const range = document.createRange();
      range.setStart(view.querySelector(from)!.firstChild!, 0);
      range.setEnd(view.querySelector(to)!.firstChild!, 4);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((done) => setTimeout(done, 40));
    });
  };

  it("quotes here or in a side chat", async () => {
    await show({ id: "c1" });
    fireEvent.click(screen.getByText("Ask in a side chat"));
    expect(useWorkspaceStore.getState().quote).toEqual({ text: "Mild", aside: true });
  });

  it("offers no side chat in a conversation that is one", async () => {
    await show({ id: "c1", nestedParentId: "p" });
    expect(screen.queryByText("Ask in a side chat")).toBeNull();
    fireEvent.click(screen.getByText("Quote"));
    expect(useWorkspaceStore.getState().quote).toEqual({ text: "Mild", aside: false });
  });

  it.each([["#mine", "#mine"], ["#text", "#other"]])("does not come up from %s to %s", async (from, to) => {
    await show({ id: "c1" }, from, to);
    expect(screen.queryByRole("toolbar", { hidden: true })).toBeNull();
  });
});

describe("sending a quote", () => {
  const send = async (aside: boolean, begin = vi.fn().mockResolvedValue({ detail: { id: "n" } })) => {
    const ctx = {
      userId: "u", selectedAgent: "g", isPrivateMode: false, attachments: [], agents: [{ id: "g" }],
      messages: [{ id: "a1", sender: "ai" }],
      currentConversation: { id: "c1", agent: { id: "g" }, messages: [{ id: "a1", sender: "ai" }] },
      currentMessage: () => "Why?", pendingCommand: null, getQuote: () => ({ text: "mild", aside }), setQuote: vi.fn(),
      setMessages: vi.fn(), setCurrentMessage: vi.fn(), setPendingCommand: vi.fn(), setAttachments: vi.fn(),
      setIsSendingMessage: vi.fn(), setCurrentConversation: vi.fn(), setConversations: vi.fn(), toast: vi.fn(),
      setThinkingState: vi.fn(), streamAbortRef: { current: null }, openStartedConversation: vi.fn(),
      beginInferenceRun: begin,
    };
    await createInferenceHandlers(ctx as never).handleSendMessage();
    return { ctx, request: begin.mock.calls[0][0] };
  };

  it("sends it here, or starts the side chat with it", async () => {
    const here = await send(false);
    expect(here.request).toMatchObject({ mode: "send", conversationId: "c1", message: { content: "> mild\n\nWhy?" } });
    const aside = await send(true);
    expect(aside.request).toMatchObject({
      mode: "new", nestedIn: { conversationId: "c1", messageId: "a1" }, message: { content: "> mild\n\nWhy?" },
    });
    expect(aside.ctx.setMessages).not.toHaveBeenCalled();
    expect(aside.ctx.openStartedConversation).toHaveBeenCalled();
  });

  it.each([true, false])("gives it back when it could not be sent (side chat: %s)", async (aside) => {
    const { ctx } = await send(aside, vi.fn().mockRejectedValue(new Error("no")));
    expect(ctx.setQuote).toHaveBeenLastCalledWith({ text: "mild", aside });
  });
});

describe("a link that opens a prepared chat", () => {
  const agents = [
    { id: "1", name: "Omni-Agent", isActive: true }, { id: "2", name: "Old one", isActive: false },
  ] as Agent[];
  const Chat = ({ list, pick, write }: { list: Agent[]; pick: () => void; write: () => void }) => {
    usePreparedChat({ ready: true, agents: list, selectAgent: pick, writeDraft: write });
    return <output>{useLocation().search}</output>;
  };
  const open = (address: string, list = agents) => {
    const [pick, write] = [vi.fn(), vi.fn()];
    const view = render(
      <MemoryRouter initialEntries={[address]}><Chat list={list} pick={pick} write={write} /></MemoryRouter>,
    );
    return { pick, write, search: () => view.container.textContent };
  };

  it("chooses the agent, writes the message and leaves the address clean", () => {
    const { pick, write, search } = open("/?agent=omni-agent&prompt=Plan%20my%20week");
    expect(pick).toHaveBeenCalledWith("1");
    expect(write).toHaveBeenCalledExactlyOnceWith("Plan my week");
    expect(search()).toBe("");
  });

  it("waits for the agents, and never picks one that is off", () => {
    expect(open("/?agent=Omni-Agent&prompt=Hi", []).write).not.toHaveBeenCalled();
    const { pick, write } = open("/?agent=Old%20one&prompt=Hi");
    expect(pick).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledWith("Hi");
  });
});
