// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Plate, PlateContent } from "platejs/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Mermaid blocks of a Markdown file, drawn as diagrams.
 *
 * Pinned on a real canvas editor with Mermaid itself stood in for (happy-dom
 * lays nothing out): reading shows the drawing alone, with the chat's
 * configuration; another code block never loads the library; editing opens the
 * code on the diagram, the drawing follows it, and closing goes back; code that
 * does not parse is shown with a note; the caret, a suggestion or a Find match
 * in closed code opens it; and none of it touches the document's text. Then the
 * file preview's renderer, which draws them only for a file.
 */

const { mermaid } = vi.hoisted(() => ({
  mermaid: { initialize: vi.fn(), render: vi.fn() },
}));
vi.mock("mermaid", () => ({ default: mermaid }));

import { createCanvasEditor, findPlugin } from "@/features/canvas/lib/editorKit";
import { markdownToValue, valueToMarkdown } from "@/features/canvas/lib/markdown";
import { editorTexts, suggestionValue } from "@/features/canvas/lib/suggestions";
import { MERMAID_CONFIG } from "@/shared/lib/mermaid";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { TooltipProvider } from "@/shared/ui/tooltip";

const DOC = "# Plan\n\nBefore.\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nAfter.\n";
const BROKEN = "```mermaid\nflowchart LR\n  A -->\n```\n";
const PLAIN = "```python\nprint('mermaid')\n```\n";

type Editor = ReturnType<typeof createCanvasEditor>;
const editorOf = (markdown: string) => createCanvasEditor(markdownToValue(markdown));
const md = (editor: Editor) => valueToMarkdown(editor.children as never);

function Doc({
  editor,
  readOnly = false,
  onEdited,
}: {
  editor: Editor;
  readOnly?: boolean;
  onEdited?: () => void;
}) {
  return (
    <TooltipProvider>
      <Plate editor={editor} readOnly={readOnly} onValueChange={onEdited}>
        <PlateContent aria-label="doc" />
      </Plate>
    </TooltipProvider>
  );
}

const codeState = () =>
  document.querySelector("[data-canvas-diagram-code]")?.getAttribute("data-canvas-diagram-code");

beforeEach(() => {
  mermaid.initialize.mockReset();
  mermaid.render.mockReset();
  // Like the library: a drawing of the code, or a refusal when it does not parse.
  mermaid.render.mockImplementation(async (id: string, code: string) => {
    if (/-->\s*$/.test(code)) throw new Error("Parse error on line 2");
    return { svg: `<svg id="${id}"><text>${code.length}</text></svg>` };
  });
});

describe("reading", () => {
  it("draws a mermaid block with the chat's configuration, and shows no code or button", async () => {
    render(<Doc editor={editorOf(DOC)} readOnly />);
    const diagram = await screen.findByRole("img", { name: "Diagram" });
    expect(diagram.querySelector("svg")).not.toBeNull();
    expect(mermaid.initialize).toHaveBeenCalledWith(MERMAID_CONFIG);
    expect(MERMAID_CONFIG).toMatchObject({ securityLevel: "strict", suppressErrorRendering: true });
    expect(mermaid.render.mock.calls[0][1]).toBe("flowchart LR\n  A --> B");
    expect(codeState()).toBe("closed");
    expect(screen.queryByRole("button", { name: /code/i })).toBeNull();
  });

  it("names the diagram by its own title", async () => {
    render(
      <Doc editor={editorOf("```mermaid\nflowchart LR\n  accTitle: The flow\n  A --> B\n```\n")} readOnly />,
    );
    expect(await screen.findByRole("img", { name: "Diagram: The flow" })).toBeInTheDocument();
  });

  it("leaves other code alone, and never loads the library for it", async () => {
    render(<Doc editor={editorOf(PLAIN)} readOnly />);
    expect(screen.getByText("print('mermaid')")).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(codeState()).toBeUndefined();
    expect(mermaid.initialize).not.toHaveBeenCalled();
  });

  it("shows the code with a note when it does not parse, and the rest of the document stays", async () => {
    render(<Doc editor={editorOf(`Before.\n\n${BROKEN}\nAfter.\n`)} readOnly />);
    expect(await screen.findByText(/can't be drawn/)).toBeInTheDocument();
    expect(codeState()).toBe("open");
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("After.")).toBeInTheDocument();
  });
});

describe("editing", () => {
  it("opens the code, redraws what is typed, and closes back to the diagram", async () => {
    const editor = editorOf(DOC);
    render(<Doc editor={editor} />);
    await screen.findByRole("img", { name: "Diagram" });
    expect(codeState()).toBe("closed");

    fireEvent.click(screen.getByRole("button", { name: "Edit the diagram's code" }));
    await waitFor(() => expect(codeState()).toBe("open"));
    expect(editor.selection?.anchor).toEqual({ path: [2, 0, 0], offset: 0 });

    act(() => {
      editor.tf.select(editor.api.end([2])!);
      editor.tf.insertText(" --> C");
    });
    await waitFor(
      () => expect(mermaid.render.mock.lastCall?.[1]).toBe("flowchart LR\n  A --> B --> C"),
      { timeout: 2000 },
    );

    fireEvent.click(screen.getByRole("button", { name: "Close the code" }));
    await waitFor(() => expect(codeState()).toBe("closed"));
    expect(editor.selection).toBeNull();
    expect(screen.getByRole("img", { name: "Diagram" })).toBeInTheDocument();
    expect(md(editor)).toBe(DOC.replace("A --> B", "A --> B --> C"));
    act(() => editor.undo());
    expect(md(editor)).toBe(DOC);
  });

  it("changes nothing in the document by drawing, opening or closing", async () => {
    const editor = editorOf(DOC);
    const edited = vi.fn();
    render(<Doc editor={editor} onEdited={edited} />);
    await screen.findByRole("img", { name: "Diagram" });
    fireEvent.click(screen.getByRole("button", { name: "Edit the diagram's code" }));
    fireEvent.click(await screen.findByRole("button", { name: "Close the code" }));
    await waitFor(() => expect(codeState()).toBe("closed"));
    expect(edited).not.toHaveBeenCalled();
    expect(md(editor)).toBe(DOC);
  });

  it("never leaves the caret in code nobody sees", async () => {
    const editor = editorOf(DOC);
    render(<Doc editor={editor} />);
    await screen.findByRole("img", { name: "Diagram" });
    act(() => editor.tf.select(editor.api.start([2])!));
    await waitFor(() => expect(codeState()).toBe("open"));
    act(() => editor.tf.select(editor.api.start([3])!));
    await waitFor(() => expect(codeState()).toBe("closed"));
    // Backspace after it goes into the code, and takes no text along.
    act(() => editor.tf.deleteBackward("character"));
    await waitFor(() => expect(codeState()).toBe("open"));
    expect(md(editor)).toBe(DOC);
  });
});

describe("what the drawing cannot show opens the code", () => {
  it("a Find match in it", async () => {
    const editor = editorOf(DOC);
    render(<Doc editor={editor} readOnly />);
    await screen.findByRole("img", { name: "Diagram" });
    act(() => editor.setOption(findPlugin, "search", "FLOWCHART"));
    await waitFor(() => expect(codeState()).toBe("open"));
    act(() => editor.setOption(findPlugin, "search", ""));
    await waitFor(() => expect(codeState()).toBe("closed"));
  });

  it("suggestions in it, the diagram drawn as they propose", async () => {
    const proposed = DOC.replace("A --> B", "A --> C");
    const editor = createCanvasEditor(suggestionValue(DOC, proposed));
    render(<Doc editor={editor} readOnly />);
    await screen.findByRole("img", { name: "Diagram" });
    expect(codeState()).toBe("open");
    expect(mermaid.render.mock.lastCall?.[1]).toBe("flowchart LR\n  A --> C");
    expect(editorTexts(editor.children as never)).toEqual({ text: DOC, proposed });
  });
});

describe("a Markdown file's preview", () => {
  it("draws its diagrams, and keeps other code and undrawable diagrams as code", async () => {
    const { container } = render(<MarkdownRenderer content={`${DOC}\n${PLAIN}\n${BROKEN}`} diagrams />);
    expect(await screen.findByRole("img", { name: "Diagram" })).toBeInTheDocument();
    expect(await screen.findByText(/can't be drawn/)).toBeInTheDocument();
    expect([...container.querySelectorAll("pre")].map((block) => block.textContent?.trim())).toEqual([
      "print('mermaid')",
      "flowchart LR\n  A -->",
    ]);
  });

  it("shows them as code anywhere else", async () => {
    render(<MarkdownRenderer content={DOC} />);
    expect(screen.getByText(/flowchart LR/)).toBeInTheDocument();
    expect(mermaid.render).not.toHaveBeenCalled();
  });
});
