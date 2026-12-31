// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useRef, useState, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The composer's one row and two rows (Claude.ai / ChatGPT style), in a
 * conversation and on the new chat's centred composer alike.
 *
 * Pinned: focus and a short text keep one row ("+", the text, Edits, mic and
 * send); a text that wraps at the one-row width, or holds a newline, opens two
 * rows; once open it stays open while there is text (no flip-flop at the
 * boundary, where the wider two-row text fits on one line again); an empty
 * draft folds it back; an attachment, or a chip that leaves no room to type,
 * opens it. The textarea is never remounted, and the controls are in both.
 */

import { ChatInputBar } from "@/features/chat/components/ChatInputBar";
import { ComposerFooter } from "@/features/chat/components/ComposerFooter";
import { composerOpens, type ComposerRowsState } from "@/features/chat/lib/composerLayout";
import type { ComposerAgentMode, DictationStatus } from "@/shared/lib/types";
import { ComposerModeChip } from "@/shared/ui/composer-mode-chip";
import { Textarea } from "@/shared/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";

const REST: ComposerRowsState = { draft: "", attachmentCount: 0, wrapsInOneRow: false, crowded: false, open: false };

describe("when the composer takes two rows", () => {
  it("keeps one row for a short text", () => {
    expect(composerOpens(REST)).toBe(false);
    expect(composerOpens({ ...REST, draft: "hello" })).toBe(false);
  });

  it("opens when the text wraps at the one-row width, or holds a newline", () => {
    expect(composerOpens({ ...REST, draft: "a long line", wrapsInOneRow: true })).toBe(true);
    expect(composerOpens({ ...REST, draft: "one\ntwo" })).toBe(true);
  });

  it("stays open while there is text, even where it would fit one row again", () => {
    expect(composerOpens({ ...REST, draft: "fits again", open: true, wrapsInOneRow: false })).toBe(true);
  });

  it("folds when the draft is empty", () => {
    expect(composerOpens({ ...REST, draft: "", open: true })).toBe(false);
  });

  it("opens for an attachment, and for a chip that leaves no room to type", () => {
    expect(composerOpens({ ...REST, attachmentCount: 1 })).toBe(true);
    expect(composerOpens({ ...REST, crowded: true })).toBe(true);
  });
});

function Bar({
  newChat = false,
  attachments = [],
  mode = "chat",
  dictation,
}: {
  newChat?: boolean;
  attachments?: unknown[];
  mode?: "chat" | "voice";
  dictation?: (setDraft: (text: string) => void) => Partial<ComponentProps<typeof ChatInputBar>>;
}) {
  const [draft, setDraft] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  return (
    <TooltipProvider>
      <ChatInputBar
        attachments={attachments}
        isPrivateMode={false}
        isMessagesEmpty={newChat}
        liftY={newChat ? -200 : null}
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
        footer={<ComposerFooter agent={<button type="button">Omni</button>} controls={<button type="button">Edits</button>} />}
        mode={mode}
        {...dictation?.(setDraft)}
      />
    </TooltipProvider>
  );
}

const rows = () => screen.getByTestId("composer-shell").getAttribute("data-rows");
const textarea = () => screen.getByRole("textbox");
const type = (value: string) => fireEvent.change(textarea(), { target: { value } });

afterEach(() => vi.restoreAllMocks());

describe.each([
  ["in a conversation", false],
  ["on the new chat", true],
])("the composer %s", (_, newChat) => {
  it("is one row at rest and while focused with a short text, with every control in it", () => {
    render(<Bar newChat={newChat} />);
    expect(rows()).toBe("1");
    const before = textarea();
    act(() => before.focus());
    type("hello");
    expect(rows()).toBe("1");
    expect(textarea()).toBe(before);
    expect(document.activeElement).toBe(before);
    for (const name of ["Add files and more", "Edits", "Start voice dictation", "Send message"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    expect(screen.getByTestId("composer-grid").style.gridTemplateAreas).toBe('"left text right"');
  });

  it("has its footer under the card: the agent, then the approval mode; none in voice mode", () => {
    const { rerender } = render(<Bar newChat={newChat} />);
    const footer = screen.getByTestId("composer-footer");
    expect(within(footer).getAllByRole("button").map((b) => b.textContent)).toEqual(["Omni", "Edits"]);
    expect(screen.getByTestId("composer-shell").contains(footer)).toBe(false);
    rerender(<Bar newChat={newChat} mode="voice" />);
    expect(screen.queryByTestId("composer-footer")).toBeNull();
  });

  it("opens on a newline, stays open while there is text, folds when empty", () => {
    render(<Bar newChat={newChat} />);
    type("one\ntwo");
    expect(rows()).toBe("2");
    expect(screen.getByTestId("composer-grid").style.gridTemplateAreas).toBe('"text text text" "left . right"');
    // Back to text that fits one line: still two rows (no flip-flop).
    type("one");
    expect(rows()).toBe("2");
    type("");
    expect(rows()).toBe("1");
  });

  it("opens when the text wraps at the one-row width", () => {
    render(<Bar newChat={newChat} />);
    // happy-dom lays nothing out: the one-row textarea reports two lines of text.
    vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockReturnValue(72);
    type("a sentence long enough to wrap in the one row");
    expect(rows()).toBe("2");
  });

  it("opens for an attachment", () => {
    render(<Bar newChat={newChat} attachments={[{ name: "a.txt", type: "text/plain" }]} />);
    expect(rows()).toBe("2");
  });
});

describe("dictating", () => {
  /** A composer whose dictation is transcribed to `transcript` at once. */
  function Dictating({ transcript, onSend }: { transcript: string; onSend?: () => void }) {
    const [status, setStatus] = useState<DictationStatus>("idle");
    return (
      <Bar
        dictation={(setDraft) => ({
          dictationStatus: status,
          onDictationStatusChange: setStatus,
          handleSendMessage: onSend ?? (() => {}),
          onDictationSubmit: async () => {
            setDraft(transcript);
            setStatus("idle");
            return transcript !== "";
          },
        })}
      />
    );
  }

  const stopTrack = vi.fn();
  class Recorder {
    state = "inactive";
    mimeType = "audio/webm";
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    start() {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob(["sound"]) });
      this.onstop?.();
    }
  }
  beforeEach(() => {
    stopTrack.mockClear();
    vi.stubGlobal("MediaRecorder", Recorder);
    // happy-dom has no microphone.
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }) },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  const press = async (name: string) => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
  };

  it("puts a transcript that takes a second line in two rows", async () => {
    vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockReturnValue(72);
    render(<Dictating transcript="a dictated sentence long enough to wrap" />);
    await press("Start voice dictation");
    expect(screen.getByTestId("dictation-wave")).toBeInTheDocument();
    await press("Stop and insert the text");
    expect(textarea()).toHaveValue("a dictated sentence long enough to wrap");
    expect(rows()).toBe("2");
    expect(stopTrack).toHaveBeenCalled();
  });

  it.each([
    ["Stop and insert the text", "hello", 0],
    ["Stop and send", "hello", 1],
    // Nothing was heard: an older draft must not go out by itself.
    ["Stop and send", "", 0],
  ])("%s, with \"%s\" heard, sends %i messages", async (button, transcript, sent) => {
    const onSend = vi.fn();
    render(<Dictating transcript={transcript} onSend={onSend} />);
    await press("Start voice dictation");
    await press(button);
    expect(onSend).toHaveBeenCalledTimes(sent);
  });

  it("throws the recording away and lets go of the microphone", async () => {
    render(<Dictating transcript="never" />);
    await press("Start voice dictation");
    await press("Cancel voice dictation");
    expect(textarea()).toHaveValue("");
    expect(stopTrack).toHaveBeenCalled();
  });
});

describe("switching the composer's mode", () => {
  const mode = (command: string, label: string): ComposerAgentMode => ({
    command,
    agentId: null,
    label,
    // Any component stands in for the agent's lucide icon.
    icon: (() => null) as unknown as ComposerAgentMode["icon"],
    placeholder: `Describe the ${label.toLowerCase()} you want built in as much detail as you like`,
    onExit: () => {},
  });

  it("replaces the chip in place: the leaving one is out of the row, never beside the new one", () => {
    // happy-dom lays nothing out; framer pops only an element with a size.
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(32);
    const { rerender } = render(
      <TooltipProvider>
        <div style={{ position: "relative" }}>
          <ComposerModeChip mode={mode("deep-research", "Deep research")} />
        </div>
      </TooltipProvider>,
    );
    rerender(
      <TooltipProvider>
        <div style={{ position: "relative" }}>
          <ComposerModeChip mode={mode("workflow", "Workflow builder")} />
        </div>
      </TooltipProvider>,
    );
    const chips = screen.getAllByTestId("composer-mode-chip");
    const entering = chips.find((chip) => chip.dataset.command === "workflow");
    expect(entering).toBeDefined();
    const leaving = chips.filter((chip) => chip.dataset.command !== "workflow");
    // popLayout pins the leaving chip absolutely (a style rule keyed by this
    // attribute): it takes no room in the row while it fades.
    for (const chip of leaving) expect(chip).toHaveAttribute("data-motion-pop-id");
    expect(entering).not.toHaveAttribute("data-motion-pop-id");
  });

  it("draws an empty bar's placeholder on one line that ends in an ellipsis", () => {
    render(<Bar />);
    const placeholder = screen.getByTestId("composer-placeholder");
    expect(placeholder).toHaveClass("truncate");
    expect(placeholder).toHaveAttribute("aria-hidden");
    // The textarea keeps its own placeholder for assistive tech.
    expect(textarea()).toHaveAttribute("placeholder");
    type("hi");
    expect(screen.queryByTestId("composer-placeholder")).toBeNull();
  });
});
