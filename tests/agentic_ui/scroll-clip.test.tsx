// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));

import { ApprovalCard } from "@/features/chat/components/ApprovalCard";
import { HitlActionSummary } from "@/features/chat/components/message_parts/HitlActionSummary";
import { WriteView } from "@/features/chat/components/message_parts/tool_views/FileToolViews";
import { openPaneHeight } from "@/features/chat/lib/paneHeight";

/**
 * One rule for everything long inside a card or a tool's row: it opens up to a
 * point and scrolls inside from there, so what closes it stays on the screen.
 * Pinned: the height (`openPaneHeight`), and that the approval card, its record
 * and the tool rows all follow it, with a named area the keyboard can scroll.
 */
const CONTENT = Array.from({ length: 158 }, (_, n) => `line ${n + 1}`).join("\n");

/** happy-dom lays nothing out: every content is `full` px tall, every card `card` px. */
const layout = ({ full, card = 0 }: { full: number; card?: number }) => {
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(full);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return "clipCard" in this.dataset ? card : 0;
  });
};
const WINDOW = { width: window.innerWidth, height: window.innerHeight };
const sized = (width: number, height: number) => Object.assign(window, { innerWidth: width, innerHeight: height });

beforeEach(() => void sized(1280, 900));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sized(WINDOW.width, WINDOW.height);
});

describe("openPaneHeight", () => {
  it("is half of the window, less on a phone", () => {
    expect(openPaneHeight({ width: 1280, height: 900 }, null)).toBe(450);
    expect(openPaneHeight({ width: 390, height: 800 }, null)).toBe(320);
  });

  it("leaves room for the rest of its card, and always a few lines", () => {
    expect(openPaneHeight({ width: 1280, height: 900 }, 300)).toBe(330);
    for (const height of [560, 700, 900, 1400]) {
      for (const around of [200, 300]) expect(openPaneHeight({ width: 390, height }, around) + around).toBeLessThan(height);
    }
    expect(openPaneHeight({ width: 800, height: 360 }, 400)).toBe(120);
  });
});

const write = (path: string) => ({ name: "write_file", args: { file_path: path, content: CONTENT } });
const card = (...requests: object[]) =>
  render(
    <ApprovalCard
      interrupt={{ interruptId: "i", threadId: "t", content: { id: "i", value: { action_requests: requests } } }}
      onResolve={vi.fn()}
    />,
  );

describe("the approval card", () => {
  it("opens a long file up to where its head and buttons stay, and scrolls it inside", () => {
    layout({ full: 3200, card: 240 });
    card(write("/conversation/output/style.css"));
    expect(screen.queryByRole("group", { name: "Write style.css" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all 158 lines" }));
    const area = screen.getByRole("group", { name: "Write style.css" });
    expect(area).toHaveAttribute("tabindex", "0");
    expect(area.style.maxHeight).toBe("390px");
    expect(area).toHaveClass("overflow-y-auto");
    // What closes it stands outside of what scrolls.
    const less = screen.getByRole("button", { name: "Show less" });
    expect(area).not.toContainElement(less);
    area.scrollTop = 900;
    fireEvent.click(less);
    expect(screen.queryByRole("group", { name: "Write style.css" })).toBeNull();
    expect(screen.getByRole("button", { name: "Show all 158 lines" })).toHaveAttribute("aria-expanded", "false");
    expect(area.scrollTop).toBe(0);
  });

  it("holds a diff and a command too, which have no button", () => {
    layout({ full: 3200, card: 240 });
    card(
      { name: "edit_file", args: { file_path: "/a.css", old_string: CONTENT, new_string: "x" } },
      { name: "execute", args: { command: CONTENT } },
    );
    expect(screen.getByRole("group", { name: "Edit /a.css" }).style.maxHeight).toBe("390px");
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("in a batch gives each opened call the same", () => {
    layout({ full: 3200, card: 380 });
    card(write("/one.css"), write("/two.css"));
    fireEvent.click(screen.getByRole("button", { name: "Show all 158 lines" }));
    expect(screen.getByRole("group", { name: "Write one.css" }).style.maxHeight).toBe("250px");
  });

  it("in a batch answers only where Allow and Deny are: their touch areas stay on them", () => {
    card(write("/one.css"), write("/two.css"));
    for (const name of ["Allow", "Deny"]) {
      // Not positioned, `touch-hit` covers the whole row: a tap on "Show all" allowed the call.
      for (const button of screen.getAllByRole("button", { name })) expect(button).toHaveClass("relative", "touch-hit");
    }
  });

  it("is no scroll area while everything is in view", () => {
    layout({ full: 90, card: 240 });
    card({ name: "execute", args: { command: "ls" } });
    expect(screen.queryByRole("group", { name: /ls|command/i })).toBeNull();
  });
});

describe("the tool rows and the approval's record", () => {
  it("open a file up to half of the window", () => {
    layout({ full: 3200 });
    const { container } = render(<WriteView args={{ file_path: "/style.css", content: CONTENT }} />);
    fireEvent.click(within(container).getByRole("button", { name: /Show all/ }));
    expect(within(container).getByRole("group", { name: "style.css" })).toHaveAttribute("tabindex", "0");
    expect(within(container).getByRole("button", { name: "Show less" })).toBeInTheDocument();
  });

  it("open a long text the same way", () => {
    layout({ full: 3200 });
    render(<HitlActionSummary summary={{ title: "Write", fields: [{ kind: "prose", label: "Content", value: CONTENT }] }} />);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByRole("group", { name: "Content" }).style.maxHeight).toBe("450px");
  });
});
