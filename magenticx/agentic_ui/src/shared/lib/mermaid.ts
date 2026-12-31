/**
 * Mermaid diagrams, one configuration for the whole app: the chat's answers
 * (Streamdown draws those and only takes the configuration, `response.tsx`)
 * and Markdown files, in the canvas and the file preview
 * (`shared/ui/mermaid-diagram.tsx` draws those).
 *
 * The library itself is imported on the first diagram, never before: it is a
 * large chunk most pages have no use for. It arrives with Streamdown, as its
 * dependency, so both draw with the same copy.
 */
import type { MermaidConfig } from "streamdown";

/**
 * The first five are Streamdown's own defaults, spelled out so a diagram drawn
 * here follows the same rules as one in the chat: `strict` escapes HTML in a
 * diagram's labels, turns its click handlers off and sanitizes the drawing (a
 * diagram's own directives cannot lower it), and a diagram that does not parse
 * throws instead of leaving Mermaid's error picture.
 *
 * The colours are a white page in both themes, like a figure in a document.
 */
export const MERMAID_CONFIG: MermaidConfig = {
  startOnLoad: false,
  securityLevel: "strict",
  suppressErrorRendering: true,
  fontFamily: "monospace",
  theme: "base",
  themeVariables: {
    background: "#ffffff",
    mainBkg: "#ffffff",
    primaryColor: "#eef2ff",
    primaryBorderColor: "#6d5dfc",
    primaryTextColor: "#111827",
    secondaryColor: "#f8fafc",
    secondaryBorderColor: "#94a3b8",
    secondaryTextColor: "#111827",
    tertiaryColor: "#fef3c7",
    tertiaryBorderColor: "#f59e0b",
    tertiaryTextColor: "#111827",
    lineColor: "#475569",
    textColor: "#111827",
    actorBkg: "#eef2ff",
    actorBorder: "#6d5dfc",
    actorTextColor: "#111827",
    signalColor: "#475569",
    signalTextColor: "#111827",
    noteBkgColor: "#fef3c7",
    noteTextColor: "#111827",
    noteBorderColor: "#f59e0b",
  },
};

/** Past this Mermaid draws its own "too large" picture instead of refusing (its default `maxTextSize`). */
const MAX_DIAGRAM_CHARS = 50_000;

/** Whether a code block's language says it holds a diagram. */
export const isDiagramLanguage = (language: unknown): boolean =>
  typeof language === "string" && language.trim().toLowerCase() === "mermaid";

/** The title the diagram gives itself (`accTitle:` or `title:`), for its accessible name. */
export function diagramTitle(code: string): string | null {
  const title = /^\s*(?:accTitle|title)\s*:\s*(.+)$/m.exec(code)?.[1];
  return title?.trim().replace(/^(["'])(.*)\1$/, "$2") || null;
}

/** Makes each drawing's id its own: a drawing's styles and arrow heads are tied to it. */
let drawings = 0;

/**
 * Draw a diagram as SVG markup, sanitized by Mermaid. Rejects when the code is
 * not a diagram, is too large, or the library could not be loaded.
 */
export async function drawDiagram(code: string): Promise<string> {
  if (code.length > MAX_DIAGRAM_CHARS) throw new Error("diagram too large");
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize(MERMAID_CONFIG);
  drawings += 1;
  const { svg } = await mermaid.render(`diagram-${drawings}`, code);
  return svg;
}
