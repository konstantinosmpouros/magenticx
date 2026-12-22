// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { ChatInputBar } from "@/features/chat/components/ChatInputBar";
import { Textarea } from "@/shared/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";

/**
 * Esc in the message box is the Stop button while an answer is being written.
 * It keeps the draft and the focus, and gives way to whatever is open: the
 * command menu, or a dialog that took the key first.
 */
function Bar({ busy, onStop, slash }: { busy: boolean; onStop: () => void; slash?: unknown }) {
  const [draft, setDraft] = useState("next question");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  return (
    <TooltipProvider>
      <ChatInputBar
        attachments={[]}
        isPrivateMode={false}
        isMessagesEmpty={false}
        liftY={null}
        currentMessage={draft}
        setCurrentMessage={setDraft}
        handlePaste={() => {}}
        handleSendMessage={vi.fn()}
        handleStopStreaming={onStop}
        isStreaming={busy}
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
        slash={slash as never}
      />
    </TooltipProvider>
  );
}

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox");

describe("Esc in the message box", () => {
  it("stops the answer, and keeps the draft and the focus", () => {
    const stop = vi.fn();
    render(<Bar busy onStop={stop} />);
    box().focus();
    // fireEvent says false when the key was taken (preventDefault).
    expect(fireEvent.keyDown(box(), { key: "Escape" })).toBe(false);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(box().value).toBe("next question");
    expect(document.activeElement).toBe(box());
  });

  it("is left to the rest of the app when nothing is running", () => {
    const stop = vi.fn();
    render(<Bar busy={false} onStop={stop} />);
    expect(fireEvent.keyDown(box(), { key: "Escape" })).toBe(true);
    expect(stop).not.toHaveBeenCalled();
  });

  it("closes the open command menu first", () => {
    const stop = vi.fn();
    const onKeyDown = vi.fn(() => true);
    render(
      <Bar busy onStop={stop} slash={{ open: false, items: [], onKeyDown, onDraftChange: vi.fn(), onCaretMove: vi.fn() }} />,
    );
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
  });

  it("does nothing when a dialog already took the key", () => {
    const stop = vi.fn();
    render(<Bar busy onStop={stop} />);
    const dialog = (event: Event) => event.preventDefault();
    document.addEventListener("keydown", dialog, { capture: true });
    fireEvent.keyDown(box(), { key: "Escape" });
    document.removeEventListener("keydown", dialog, { capture: true });
    expect(stop).not.toHaveBeenCalled();
  });
});
