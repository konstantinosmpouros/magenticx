// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

/**
 * The composer folding into one row (Claude.ai / ChatGPT style).
 *
 * Pinned: it folds only when the draft is empty, nothing is attached, no mode
 * chip is on, nothing is queued, it is not focused, no menu is open, no
 * dictation or IME composition is running, and it is not the new chat's
 * centred composer; folded, one row holds "+", the text and mic + send, and
 * the approval / effort controls wait for two rows; focus opens it with the
 * same textarea (never remounted, its label kept); Esc on an empty bar folds
 * it again.
 */

import { ChatInputBar } from "@/features/chat/components/ChatInputBar";
import { composerFolds, type ComposerFoldState } from "@/features/chat/lib/composerLayout";
import type { ComposerAgentMode } from "@/shared/lib/types";
import { Textarea } from "@/shared/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";

const IDLE: ComposerFoldState = {
  draft: "",
  attachmentCount: 0,
  hasModeChip: false,
  hasQueued: false,
  focused: false,
  menuOpen: false,
  dictating: false,
  composing: false,
  isNewChat: false,
};

describe("when the composer folds", () => {
  it("folds only when empty, unfocused and with nothing on it", () => {
    expect(composerFolds(IDLE)).toBe(true);
  });

  it.each([
    ["text in the draft", { draft: "h" }],
    ["only spaces typed", { draft: "  " }],
    ["an attachment", { attachmentCount: 1 }],
    ["a mode chip (Deep research)", { hasModeChip: true }],
    ["a queued message", { hasQueued: true }],
    ["focus", { focused: true }],
    ["the + or slash menu open", { menuOpen: true }],
    ["dictation running", { dictating: true }],
    ["an IME composition", { composing: true }],
    ["the new chat's centred composer", { isNewChat: true }],
  ] as const)("stays in two rows with %s", (_, change) => {
    expect(composerFolds({ ...IDLE, ...change })).toBe(false);
  });
});

function Bar({ agentMode = null, attachments = [] }: { agentMode?: ComposerAgentMode | null; attachments?: unknown[] }) {
  const [draft, setDraft] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  return (
    <TooltipProvider>
      <button type="button">elsewhere</button>
      <ChatInputBar
        attachments={attachments}
        isPrivateMode={false}
        isMessagesEmpty={false}
        currentMessage={draft}
        setCurrentMessage={setDraft}
        handlePaste={() => {}}
        handleSendMessage={vi.fn()}
        isImageFile={() => false}
        getImageUrl={() => ""}
        handleImageClick={() => {}}
        removeAttachment={() => {}}
        handleFileUpload={() => {}}
        fileInputRef={fileInputRef}
        textareaRef={textareaRef}
        containerRef={null}
        textareaMaxHeight={200}
        Tooltip={Tooltip}
        TooltipTrigger={TooltipTrigger}
        TooltipContent={TooltipContent}
        Textarea={Textarea}
        currentAgent={{ name: "Omni" }}
        agentMode={agentMode}
        runSettingsControl={<button type="button">Edits</button>}
      />
    </TooltipProvider>
  );
}

const shell = () => screen.getByTestId("composer-shell");
const textarea = () => screen.getByRole("textbox");

describe("the folding composer", () => {
  it("is one row at rest: +, the text, mic and send; Edits waits for two rows", () => {
    render(<Bar />);
    expect(shell()).toHaveAttribute("data-folded", "true");
    expect(screen.getByRole("button", { name: "Add files and more" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start voice dictation" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Voice mode" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edits" })).toBeNull();
    expect(screen.getByTestId("composer-grid").style.gridTemplateAreas).toContain("left text right");
  });

  it("opens on focus with the same textarea, and folds again on blur when empty", () => {
    render(<Bar />);
    const before = textarea();
    act(() => before.focus());
    expect(shell()).toHaveAttribute("data-folded", "false");
    // The same element, still focused and still named: nothing was remounted.
    expect(textarea()).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(screen.getByRole("button", { name: "Edits" })).toBeInTheDocument();
    act(() => screen.getByRole("button", { name: "elsewhere" }).focus());
    expect(shell()).toHaveAttribute("data-folded", "true");
  });

  it("stays open while there is text, even without focus", () => {
    render(<Bar />);
    act(() => textarea().focus());
    fireEvent.change(textarea(), { target: { value: "hello" } });
    act(() => screen.getByRole("button", { name: "elsewhere" }).focus());
    expect(shell()).toHaveAttribute("data-folded", "false");
  });

  it("stays open with a mode chip or an attachment", () => {
    const mode = { id: "research", label: "Research", icon: () => null, onExit: vi.fn() } as unknown as ComposerAgentMode;
    const { unmount } = render(<Bar agentMode={mode} />);
    expect(shell()).toHaveAttribute("data-folded", "false");
    unmount();
    render(<Bar attachments={[{ name: "a.txt", type: "text/plain" }]} />);
    expect(shell()).toHaveAttribute("data-folded", "false");
  });

  it("folds on Esc in an empty bar", () => {
    render(<Bar />);
    act(() => textarea().focus());
    expect(shell()).toHaveAttribute("data-folded", "false");
    act(() => {
      fireEvent.keyDown(textarea(), { key: "Escape" });
    });
    expect(shell()).toHaveAttribute("data-folded", "true");
  });
});
