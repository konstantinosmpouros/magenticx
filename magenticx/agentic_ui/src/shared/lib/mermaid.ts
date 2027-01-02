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

/**
 * For a picture of the diagram in a document: labels as SVG text, because a
 * browser may refuse to turn HTML ones into pixels (Safari does), and in the
 * document's kind of letter. A timeline is as wide as a page's text, not as the
 * window, so its letters stay readable (`spaceOutDates` thins out its dates); a pie's slices differ on paper too.
 */
const MERMAID_PRINT_CONFIG: MermaidConfig = {
  ...MERMAID_CONFIG,
  fontFamily: "Arial, Helvetica, sans-serif",
  htmlLabels: false,
  flowchart: { htmlLabels: false },
  gantt: { useWidth: 720 },
  themeVariables: {
    ...MERMAID_CONFIG.themeVariables,
    pie1: "#a78bfa",
    pie2: "#60a5fa",
    pie3: "#4ade80",
    pie4: "#fbbf24",
    pie5: "#f472b6",
    pie6: "#2dd4bf",
    pie7: "#fb923c",
    pie8: "#94a3b8",
  },
};

/** The same with a tick for each day, the one interval from which evenly spaced dates can always be chosen. */
const DAILY_TICKS_CONFIG: MermaidConfig = {
  ...MERMAID_PRINT_CONFIG,
  gantt: { ...MERMAID_PRINT_CONFIG.gantt, tickInterval: "1day" },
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
  return render(code, MERMAID_CONFIG);
}

/** The diagram as `drawDiagram` draws it, for a picture in a document. */
export async function drawDiagramForPrint(code: string): Promise<SVGSVGElement> {
  try {
    let svg = await renderForPrint(code, MERMAID_PRINT_CONFIG);
    if (dateAxes(svg).some((axis) => isUneven(axis) || hasRepeats(axis))) {
      const daily = await renderForPrint(code.replace(/^\s*tickInterval\s.*$/gm, ""), DAILY_TICKS_CONFIG);
      if (!dateAxes(daily).some(hasRepeats)) svg = daily;
    }
    dateAxes(svg).forEach(spaceOutDates);
    dropTodayOutsidePlan(svg);
    return svg;
  } finally {
    // Mermaid holds one configuration for the whole page, and the chat draws with it too.
    const { default: mermaid } = await import("mermaid");
    mermaid.initialize(MERMAID_CONFIG);
  }
}

async function renderForPrint(code: string, config: MermaidConfig): Promise<SVGSVGElement> {
  const drawn = new DOMParser().parseFromString(await render(code, config), "image/svg+xml");
  return drawn.documentElement as unknown as SVGSVGElement;
}

/** One date under (or over) a Gantt chart: its tick, where it stands, and its words. */
interface DateTick {
  element: Element;
  at: number;
  label: string;
}

/** A date's letters are 10 units high; with this much for each, and the space after a date, none touch. */
const DATE_LETTER_WIDTH = 6;
const DATE_GAP = 8;

/** The Gantt chart's date axes, each from left to right; none for another kind of diagram. */
function dateAxes(svg: SVGSVGElement): DateTick[][] {
  return Array.from(svg.querySelectorAll("g.grid")).map((axis) =>
    Array.from(axis.querySelectorAll("g.tick"))
      .map((element) => ({
        element,
        at: Number(/translate\(([-\d.]+)/.exec(element.getAttribute("transform") ?? "")?.[1]),
        label: element.textContent?.trim() ?? "",
      }))
      .sort((one, other) => one.at - other.at),
  );
}

const roomForDate = (axis: DateTick[]): number =>
  Math.max(0, ...axis.map(({ label }) => label.length)) * DATE_LETTER_WIDTH + DATE_GAP;

/**
 * Whether dates touch on ticks that are not evenly apart: "every second day"
 * starts again with each month (29, 31, 1, 3), so no choice among them is even.
 * Months differ by a few days and are even enough.
 */
function isUneven(axis: DateTick[]): boolean {
  const gaps = axis.slice(1).map(({ at }, index) => at - axis[index].at);
  const [least, most] = [Math.min(...gaps), Math.max(...gaps)];
  return least < roomForDate(axis) && most - least > most * 0.15 + 2;
}

/** Whether a date is written twice in a row: a plan of a few days gets a tick every few hours. */
const hasRepeats = (axis: DateTick[]): boolean =>
  axis.some(({ label }, index) => index > 0 && label === axis[index - 1].label);

/** Keep the first date and every second, third, … after it, so that none touches the next. */
function spaceOutDates(axis: DateTick[]): void {
  const room = roomForDate(axis);
  let every = 1;
  while (axis.some(({ at }, index) => index >= every && at - axis[index - every].at < room)) every += 1;
  axis.forEach(({ element }, index) => {
    if (index % every !== 0) element.remove();
  });
}

/**
 * A Gantt chart marks today with a line, also when the plan is over or has not
 * begun: then it runs over the sections' names, or off the picture. On paper it
 * stays only between the plan's first and last day.
 */
function dropTodayOutsidePlan(svg: SVGSVGElement): void {
  const today = svg.querySelector("line.today");
  const edges = Array.from(svg.querySelectorAll("rect.task")).flatMap((task) => {
    const start = Number(task.getAttribute("x"));
    const width = Number(task.getAttribute("width"));
    // A milestone is a square with its day in the middle.
    return task.classList.contains("milestone") ? [start + width / 2] : [start, start + width];
  });
  if (!today || edges.length === 0) return;
  const at = Number(today.getAttribute("x1"));
  if (at < Math.min(...edges) || at > Math.max(...edges)) today.remove();
}

async function render(code: string, config: MermaidConfig): Promise<string> {
  if (code.length > MAX_DIAGRAM_CHARS) throw new Error("diagram too large");
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize(config);
  drawings += 1;
  const { svg } = await mermaid.render(`diagram-${drawings}`, code);
  return svg;
}
