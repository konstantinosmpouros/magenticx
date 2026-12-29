// @vitest-environment happy-dom
/**
 * The chat header: the conversation's title carries its menu, and the messages
 * fade out under it once the conversation is scrolled.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useState } from "react";

import ChatHeader from "@/features/chat/components/ChatHeader";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";

type HeaderProps = Partial<Parameters<typeof ChatHeader>[0]>;

function Header(props: HeaderProps) {
  const [open, setOpen] = useState(false);
  return (
    <TooltipProvider>
      <SidebarProvider>
        <ChatHeader
          title="Trip to Rome"
          showPrivateToggle={false}
          isPrivateMode={false}
          onTogglePrivate={() => {}}
          showConversationActions
          conversationActionsOpen={open}
          onConversationActionsOpenChange={setOpen}
          {...props}
        />
      </SidebarProvider>
    </TooltipProvider>
  );
}

describe("the title in the chat header", () => {
  it("opens the conversation's menu", async () => {
    const onArchiveConversation = vi.fn();
    render(<Header onArchiveConversation={onArchiveConversation} />);
    const title = screen.getByRole("button", { name: "Trip to Rome: conversation actions" });
    expect(title).toHaveTextContent("Trip to Rome");
    // A mouse opens a Radix menu on pointerdown.
    fireEvent.pointerDown(title, { button: 0, pointerType: "mouse" });
    expect(await screen.findByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive" }));
    expect(onArchiveConversation).toHaveBeenCalledTimes(1);
  });

  const openMenu = () =>
    fireEvent.pointerDown(screen.getByRole("button", { name: /conversation actions/ }), { button: 0, pointerType: "mouse" });

  it("renames in place: Enter saves, Escape gives up", async () => {
    const onRenameConversation = vi.fn(() => Promise.resolve());
    render(<Header onRenameConversation={onRenameConversation} />);
    openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const field = await screen.findByRole("textbox", { name: "Rename conversation" });
    expect(field).toHaveValue("Trip to Rome");
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "Something else" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onRenameConversation).not.toHaveBeenCalled();

    openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const again = await screen.findByRole("textbox", { name: "Rename conversation" });
    fireEvent.change(again, { target: { value: " Rome in May " } });
    fireEvent.submit(again.closest("form")!);
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(onRenameConversation).toHaveBeenCalledWith("Rome in May");
  });

  it("pins and unpins, and leaves Pin out where it cannot be", async () => {
    const onTogglePinConversation = vi.fn();
    const { rerender } = render(<Header onTogglePinConversation={onTogglePinConversation} />);
    openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
    expect(onTogglePinConversation).toHaveBeenCalledTimes(1);
    rerender(<Header onTogglePinConversation={onTogglePinConversation} isConversationPinned />);
    openMenu();
    expect(await screen.findByRole("menuitem", { name: "Unpin" })).toBeInTheDocument();
    rerender(<Header />);
    expect(screen.queryByRole("menuitem", { name: /pin/i })).toBeNull();
  });

  it("is plain text in a private chat, which has no menu", () => {
    render(<Header isPrivateMode />);
    expect(screen.getByText("Trip to Rome")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /conversation actions/ })).toBeNull();
  });

  it("is absent on a new chat, and says so when a conversation has none", () => {
    const { rerender } = render(<Header title={undefined} showConversationActions={false} />);
    expect(screen.queryByRole("button", { name: /conversation actions/ })).toBeNull();
    rerender(<Header title={null} />);
    expect(screen.getByRole("button", { name: "Untitled chat: conversation actions" })).toBeInTheDocument();
  });
});

it("fades the messages out under the header only while scrolled", () => {
  const { rerender } = render(<Header />);
  expect(screen.getByTestId("chat-header-fade").className).toContain("opacity-0");
  rerender(<Header scrolled />);
  expect(screen.getByTestId("chat-header-fade").className).toContain("opacity-100");
});
