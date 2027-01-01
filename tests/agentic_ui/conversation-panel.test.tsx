// @vitest-environment happy-dom
import { useState } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ downloadLivePage: vi.fn(async () => ({ blob: new Blob(), filename: "naxos.zip" })) }));
vi.mock("@/shared/lib/api", async (original) => ({ ...(await original<object>()), ...api }));
vi.mock("@/shared/lib/download", () => ({ triggerBrowserDownload: vi.fn() }));

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));

const mobile = vi.hoisted(() => ({ value: false }));
vi.mock("@/shared/hooks/use-mobile", () => ({ useIsMobile: () => mobile.value }));

import { ConversationPanel, type AgentReview } from "@/features/chat/components/conversation_panel/ConversationPanel";
import { buildAgentMap, collectAgentMapAnswers, taskAgentNodes, type AgentMap } from "@/features/chat/lib/agentMap";
import { CanvasOpenerContext } from "@/features/chat/lib/canvasOpener";
import { usePanelPage } from "@/features/chat/hooks/usePanelPage";
import { branchFiles, branchPages, branchTimelines, splitAgents, usedHere } from "@/features/chat/lib/conversationPanel";
import { buildConversationPlans, collectPlanAnswers } from "@/features/chat/lib/conversationPlans";
import type { McpToolOriginOf } from "@/features/chat/lib/mcpToolDirectory";
import { buildTaskCardTree } from "@/features/chat/lib/taskTreeAdapter";
import { BackgroundTasksContext, type BackgroundTasksContextValue } from "@/features/inference";
import { createTimeline, reduceTimelineEvents } from "@/features/inference/timeline";
import { applyTaskFrame, createTaskTree } from "@/features/inference/taskTree";
import { AsyncTaskSchema } from "@/shared/lib/schemas";
import { CitationSourcesContext } from "@/shared/lib/citations-context";
import { SideDockContext, type SideDock } from "@/shared/lib/sideDock";
import type { AttachmentOut, CitationSource, CitationSourceMap, MessageOut, RunTimeline } from "@/shared/lib/types";
import { TooltipProvider } from "@/shared/ui/tooltip";

/**
 * The conversation's side panel: a menu that opens tabs, the agents at work
 * apart from the ones that ended (a click opens one's work), the plan, the
 * files and the live pages of the branch and what its answers used. Background tasks and the
 * browser say they are empty until the app has them.
 */

const T0 = Date.now() - 60_000;
const event = (name: string, value: unknown) => ({ type: "CUSTOM", name, value });

const tool = (id: string, name: string, args: object, result = "ok") => [
  { type: "TOOL_CALL_START", toolCallId: id, toolCallName: name },
  { type: "TOOL_CALL_ARGS", toolCallId: id, delta: JSON.stringify(args) },
  { type: "TOOL_CALL_END", toolCallId: id },
  { type: "TOOL_CALL_RESULT", toolCallId: id, content: result },
];

const file = (id: string, name: string, extra: Partial<AttachmentOut> = {}): AttachmentOut => ({
  id,
  name,
  mime: "",
  timestamp: new Date(0),
  blobId: `blob-${id}`,
  ...extra,
});
const made = (id: string, name: string) =>
  file(id, name, { origin: "generated", presented: true, sourcePath: `/conversation/output/${name}` });

const message = (id: string, sender: string, extra: Partial<MessageOut> = {}): MessageOut => ({
  id,
  sender,
  content: "",
  created_at: new Date(0),
  updated_at: new Date(0),
  attachments: [],
  ...extra,
});

const MESSAGES = [
  message("u1", "user", { content: "Plan Rome", attachments: [file("up", "tickets.pdf", { mime: "application/pdf" })] }),
  message("a1", "ai", {
    streamingStatus: "completed",
    rawEvents: [
      event("PLAN_SNAPSHOT", {
        items: [
          { content: "Find flights", status: "completed" },
          { content: "Choose museums", status: "pending" },
        ],
        updated_at: 1,
      }),
      ...tool("m1", "search_emails", {}),
      ...tool("m2", "search_emails", {}),
      ...tool("r1", "remember", { name: "hotels", summary: "Prefers hotels with breakfast" }, "Saved memory 'hotels'. It will be available in your future conversations with this user."),
    ] as MessageOut["rawEvents"],
    attachments: [made("old", "notes.md"), file("own", "scratch.py", { origin: "generated", sourcePath: "/scratch.py" })],
  }),
  message("a2", "ai", { streamingStatus: "completed", attachments: [made("new", "notes.md"), made("doc", "itinerary.docx")] }),
];

const originOf: McpToolOriginOf = (name) =>
  name === "search_emails"
    ? { serverName: "Gmail", logo: null, site: "gmail.com", tool: name, readOnly: true, destructive: false }
    : null;

const TASKS = [
  { task_id: "t1", name: "hotels researcher", description: "Find 3 hotels", status: "running", started_at: T0 },
  { task_id: "t2", name: "budget", description: "Add it up", status: "success", started_at: T0, settled_at: T0 + 48_000 },
  { task_id: "t3", name: "trains", description: "Look at trains", status: "error", started_at: T0, settled_at: T0 + 51_000 },
].map((raw) => AsyncTaskSchema.parse({ conversation_id: "c", spawned_by_message_id: "a1", ...raw }));

const treeOf = (tasks: typeof TASKS) =>
  tasks.reduce((state, task) => applyTaskFrame(state, task, "TASK_STARTED", T0), createTaskTree("c"));
const tree = treeOf(TASKS);

const agentMap = (tasks = TASKS): AgentMap =>
  buildAgentMap(collectAgentMapAnswers(MESSAGES, { messageId: null, timeline: null }), (id) =>
    id === "a1" ? taskAgentNodes("a1", buildTaskCardTree(treeOf(tasks), tasks.filter((task) => task.spawnedByMessageId === "a1"), T0)) : [],
  );

const tasksValue = () =>
  ({
    tree,
    openTaskId: null,
    openTask: vi.fn(),
    viewTask: vi.fn(),
    viewTasks: vi.fn(),
    stopTask: vi.fn(async () => {}),
    resumeTask: vi.fn(async () => {}),
    isDecisionSent: () => false,
  }) as unknown as BackgroundTasksContextValue;

const actions = () => ({ onPreview: vi.fn(), onDownload: vi.fn(), onLoad: vi.fn(async () => new Blob()) });

const V = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
const pageStarted = (folder: string, title: string) => event("PAGE_STARTED", { folder, title });
const pageReady = (folder: string, title: string, version: number, id: number) =>
  event("PAGE_READY", {
    folder,
    title,
    versionId: V(id),
    version,
    files: ["index.html", "style.css"].map((name) => ({ path: `output/${folder}/${name}`, size: 1, kind: "other" })),
    inputs: [],
    totalBytes: 2,
  });
const pageAnswer = (id: string, at: Date, ...events: object[]) =>
  message(id, "ai", { created_at: at, streamingStatus: "completed", rawEvents: events as MessageOut["rawEvents"] });
/** Two pages, the first changed again after the second was made. */
const PAGE_MESSAGES = [
  pageAnswer("p1", new Date(2026, 4, 2, 9, 0), pageReady("naxos", "A week on Naxos", 1, 1)),
  pageAnswer("p2", new Date(2026, 4, 3, 9, 0), pageReady("quiz", "Greek islands quiz", 1, 2)),
  pageAnswer("p3", new Date(2026, 4, 4, 9, 0), pageReady("naxos", "Naxos, seven days", 2, 3)),
];

function setup({
  docked = true,
  map = agentMap(),
  messages = MESSAGES,
  sources = new Map() as CitationSourceMap,
  live = { messageId: null, timeline: null } as { messageId: string | null; timeline: RunTimeline | null },
  ownPages = true,
} = {}) {
  const tasks = tasksValue();
  const fileActions = actions();
  const openCanvas = vi.fn();
  const openPage = vi.fn();
  const onClose = vi.fn();
  const plans = buildConversationPlans(collectPlanAnswers(messages, { messageId: null, timeline: null }));
  function Harness() {
    const [host, setHost] = useState<HTMLElement | null>(null);
    const dock: SideDock = { canDock: docked, openId: "conversation", host, open: vi.fn(), close: vi.fn() };
    return (
      <TooltipProvider>
        <BackgroundTasksContext.Provider value={tasks}>
          <CanvasOpenerContext.Provider value={openCanvas}>
            <CitationSourcesContext.Provider value={sources}>
            <SideDockContext.Provider value={dock}>
              <ConversationPanel
                open
                onClose={onClose}
                review={null}
                onReviewShown={() => {}}
                agentMap={map}
                plans={plans}
                agentName="Omni"
                messages={messages}
                liveMessageId={live.messageId}
                liveTimeline={live.timeline}
                fileActions={fileActions}
                pageActions={ownPages ? { userId: "u", conversationId: "c", open: openPage } : null}
              />
            </SideDockContext.Provider>
            </CitationSourcesContext.Provider>
          </CanvasOpenerContext.Provider>
        </BackgroundTasksContext.Provider>
        <div ref={setHost} />
      </TooltipProvider>
    );
  }
  render(<Harness />);
  return { user: userEvent.setup(), tasks, fileActions, openCanvas, openPage, onClose };
}

const panel = () => screen.getByTestId("conversation-panel");
const button = (name: string | RegExp) => within(panel()).getByRole("button", { name });

afterEach(() => {
  mobile.value = false;
});

describe("what the panel reads off the conversation", () => {
  it("splits the agents by whether they still work, the ended ones latest first", () => {
    const { waiting, running, finished } = splitAgents(agentMap());
    expect(waiting).toEqual([]);
    expect(running.map((agent) => agent.node.taskId)).toEqual(["t1"]);
    expect(finished.map((agent) => agent.node.taskId)).toEqual(["t3", "t2"]);
  });

  it("lists what the agent made and what the user gave, a rewritten file once, its own files not at all", () => {
    const { outputs, uploads } = branchFiles(MESSAGES);
    expect(outputs.map((entry) => entry.attachment.id)).toEqual(["doc", "new"]);
    expect(uploads.map((entry) => entry.attachment.id)).toEqual(["up"]);
  });

  it("counts sites, connectors and memory, a forgotten one left out", () => {
    const source = (id: string, url: string): CitationSource => ({ id, url, title: "", snippet: "", tool: "" });
    const sources = new Map(
      [source("a", "https://www.booking.com/1"), source("b", "https://wikipedia.org/x"), source("c", "https://booking.com/2")].map(
        (entry) => [entry.id, entry],
      ),
    );
    const none = { messageId: null, timeline: null };
    const used = usedHere(branchTimelines(MESSAGES, none, []), sources, originOf);
    expect(used.sites).toEqual([
      { host: "booking.com", pages: 2 },
      { host: "wikipedia.org", pages: 1 },
    ]);
    expect(used.connectors).toEqual([{ name: "Gmail", site: "gmail.com", times: 2 }]);
    expect(used.memories).toEqual([{ name: "hotels", summary: "Prefers hotels with breakfast" }]);

    const forgets = message("a3", "ai", {
      streamingStatus: "completed",
      rawEvents: tool("f1", "forget", { name: "hotels" }, "Forgot memory 'hotels'. It is gone permanently.") as MessageOut["rawEvents"],
    });
    expect(usedHere(branchTimelines([...MESSAGES, forgets], none, []), sources, originOf).memories).toEqual([]);
  });
});

describe("agents that wait for an approval", () => {
  const WAITING = ["writer", "booking"].map((name, i) =>
    AsyncTaskSchema.parse({
      conversation_id: "c", spawned_by_message_id: "a1", task_id: `w${i}`, name, description: `Ask ${name}`, status: "waiting", started_at: T0 + i,
    }),
  );
  const resumed = (id: string, tasks: typeof TASKS) =>
    tasks.map((task) => (task.taskId === id ? { ...task, status: "running" as const } : task));

  /** The panel as the page drives it: a review request, and tasks that move on. */
  function mount(review: AgentReview, start = [...WAITING, ...TASKS]) {
    let move: (tasks: typeof TASKS) => void = () => {};
    function Page() {
      const [tasks, setTasks] = useState(start);
      const [asked, setAsked] = useState<AgentReview | null>(review);
      move = setTasks;
      return (
        <TooltipProvider>
          <BackgroundTasksContext.Provider value={{ ...tasksValue(), tree: treeOf(tasks) }}>
            <ConversationPanel
              open
              onClose={() => {}}
              review={asked}
              onReviewShown={() => setAsked(null)}
              agentMap={agentMap(tasks)}
              plans={buildConversationPlans([])}
              agentName="Omni"
              messages={MESSAGES}
              liveMessageId={null}
              liveTimeline={null}
              fileActions={actions()}
              pageActions={null}
            />
          </BackgroundTasksContext.Provider>
        </TooltipProvider>
      );
    }
    render(<Page />);
    return { move: (tasks: typeof TASKS) => act(() => move(tasks)) };
  }

  it("come first, in a group of their own, when the panel is asked for them", () => {
    mount({ taskId: null });
    expect(button(/^Waiting for you/)).toHaveTextContent("2");
    expect(button(/^Running/)).toHaveTextContent("1");
    const names = within(panel()).getAllByRole("listitem").map((row) => row.textContent ?? "");
    expect(names[0]).toContain("Ask writer");
    expect(names[1]).toContain("Ask booking");
  });

  it("lead from one answered approval to the next, then back to the list", () => {
    const all = [...WAITING, ...TASKS];
    const { move } = mount({ taskId: "w0" });
    expect(button("Close Writer")).toBeInTheDocument();
    const afterFirst = resumed("w0", all);
    move(afterFirst);
    expect(button("Close Booking")).toBeInTheDocument();
    move(resumed("w1", afterFirst));
    expect(within(panel()).queryByRole("button", { name: /^Waiting for you/ })).toBeNull();
    expect(within(panel()).getByText("5 agents")).toBeInTheDocument();
  });

  it("leaves an agent open that was at work when it was opened", () => {
    const { move } = mount({ taskId: "t1" });
    move(resumed("w0", [...WAITING, ...TASKS]));
    expect(button("Close Hotels Researcher")).toBeInTheDocument();
  });

  it("opens an agent clicked in the chat, one that another branch or another agent started too", () => {
    const elsewhere = [
      { task_id: "e1", name: "editor", description: "Edit it", spawned_by_message_id: "other" },
      { task_id: "e2", name: "proofreader", description: "Read it", parent_task_id: "e1" },
    ].map((raw) => AsyncTaskSchema.parse({ conversation_id: "c", status: "running", started_at: T0, ...raw }));
    mount({ taskId: "e2" }, [...TASKS, ...elsewhere]);
    expect(button("Close Proofreader")).toBeInTheDocument();
    expect(within(panel()).getByText("Read it")).toBeInTheDocument();
    expect(within(panel()).getByText(/^Editor/)).toBeInTheDocument();
    fireEvent.click(button("Agents"));
    expect(within(panel()).getByText("3 agents")).toBeInTheDocument();
  });
});

describe("the conversation panel", () => {
  it("starts on a menu that says how much each tab holds", () => {
    setup();
    expect(within(panel()).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "Agents1 running",
      "Background tasks",
      "Browser",
      "Plan1 of 2",
      "Files3",
      "Live pages",
      "Used here1",
    ]);
  });

  it("opens tabs, keeps them, and closing one shows its neighbour", async () => {
    const { user } = setup();
    await user.click(button(/^Plan/));
    await user.click(button("Open another tab"));
    await user.click(button("Browser"));
    expect(within(panel()).getByText("No browser open")).toBeInTheDocument();

    await user.click(button("Close Browser"));
    expect(button("Plan")).toHaveAttribute("aria-current", "true");
    await user.click(button("Close Plan"));
    expect(button(/^Agents/)).toBeInTheDocument();
  });

  it("shows the agents at work, the ended ones folded, and stops one", async () => {
    const { user, tasks } = setup();
    await user.click(button(/^Agents/));
    expect(within(panel()).getByText("3 agents")).toBeInTheDocument();
    expect(button(/^Hotels Researcher/)).toHaveTextContent("Find 3 hotels");
    expect(within(panel()).queryByText("Budget")).toBeNull();

    await user.click(button(/^Finished/));
    // An ended one says what it was asked too: many are started under one name.
    expect(button(/^Budget/)).toHaveTextContent("Add it up");
    expect(button(/^Budget/)).toHaveTextContent("0:48");
    expect(button(/^Trains/)).toHaveTextContent("Failed");

    await user.click(button("Stop Hotels Researcher"));
    expect(tasks.stopTask).toHaveBeenCalledWith("t1");
  });

  it("opens an agent's work in the tab, named after it, and goes back", async () => {
    const { user, tasks } = setup();
    await user.click(button(/^Agents/));
    await user.click(button(/^Hotels Researcher/));
    expect(tasks.viewTask).toHaveBeenCalledWith("t1");
    expect(button("Close Hotels Researcher")).toBeInTheDocument();
    expect(within(panel()).getByText("Find 3 hotels")).toBeInTheDocument();
    // Reading only: there is nowhere to write to it.
    expect(within(panel()).queryByRole("textbox")).toBeNull();

    await user.click(button("Agents"));
    expect(within(panel()).getByText("3 agents")).toBeInTheDocument();
  });

  it("opens the agent map and the full plan in the centre; Escape there leaves the panel open", async () => {
    const { user, onClose } = setup();
    await user.click(button(/^Agents/));
    await user.click(button("Agent flow"));
    expect(await screen.findByRole("dialog", { name: "Agent map" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Agent map" })).toBeNull());

    await user.click(button("Open another tab"));
    await user.click(button(/^Plan/));
    expect(within(panel()).getByText("1 of 2 done")).toBeInTheDocument();
    await user.click(button("Full plan"));
    expect(await screen.findByRole("dialog", { name: "Plan" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("opens a document in the canvas and an upload in the preview", async () => {
    const { user, openCanvas, fileActions, onClose } = setup();
    await user.click(button(/^Files/));
    await user.click(button("Open notes.md"));
    expect(openCanvas).toHaveBeenCalledWith("/conversation/output/notes.md");
    await user.click(button("Open tickets.pdf"));
    expect(fileActions.onPreview).toHaveBeenCalledWith(MESSAGES[0].attachments?.[0], MESSAGES[0]);
    // Beside the chat it stands next to what opened.
    expect(onClose).not.toHaveBeenCalled();
  });

  it("reads the agents' work for what was used, and shows the first sites until all are asked for", async () => {
    const sources: CitationSourceMap = new Map(
      Array.from({ length: 12 }, (_, i) => [`s${i}`, { id: `s${i}`, url: `https://site${i}.com/a` } as CitationSource]),
    );
    const { user, tasks } = setup({ sources });
    await user.click(button(/^Used here/));
    expect(tasks.viewTasks).toHaveBeenCalledWith(["t1", "t2", "t3"]);
    expect(within(panel()).getAllByText(/^site\d+\.com$/)).toHaveLength(8);
    await user.click(button("Show all 12"));
    expect(within(panel()).getAllByText(/^site\d+\.com$/)).toHaveLength(12);
    await user.click(button("Close Used here"));
    expect(tasks.viewTasks).toHaveBeenLastCalledWith([]);
  });

  it("moves the open tabs sideways with a mouse's wheel", async () => {
    const { user } = setup();
    await user.click(button(/^Plan/));
    const strip = within(panel()).getByRole("navigation", { name: "Open tabs" });
    fireEvent.wheel(strip, { deltaY: 40 });
    expect(strip.scrollLeft).toBe(40);
  });

  it("closes on Escape from inside it", async () => {
    const { onClose, user } = setup();
    act(() => panel().focus());
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("is a sheet on a phone, steps aside for a file it opens, and downloads what a phone cannot show", async () => {
    mobile.value = true;
    const { user, onClose, fileActions, openCanvas } = setup({ docked: false });
    expect(screen.getByRole("dialog", { name: "This conversation" })).toBe(panel());
    await user.click(button(/^Files/));
    await user.click(button("Open tickets.pdf"));
    expect(fileActions.onDownload).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await user.click(button("Open notes.md"));
    expect(openCanvas).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("says what each tab is for while it is empty", async () => {
    const { user } = setup({ map: { answers: [], subagentCount: 0, runningCount: 0 }, messages: [] });
    for (const [tab, title] of [
      ["Agents", "No agents yet"],
      ["Background tasks", "No background tasks"],
      ["Plan", "No plan yet"],
      ["Files", "No files yet"],
      ["Live pages", "No live pages yet"],
      ["Used here", "Nothing used yet"],
    ]) {
      await user.click(button(tab));
      expect(within(panel()).getByText(title)).toBeInTheDocument();
      await user.click(button("Open another tab"));
    }
  });
});

describe("the live pages", () => {
  const live = (...events: object[]) => ({
    messageId: "p4",
    timeline: reduceTimelineEvents(createTimeline(), events as Parameters<typeof reduceTimelineEvents>[1]),
  });
  const none = { messageId: null, timeline: null };

  it("are one entry per page, the one changed last first, with its earlier versions", () => {
    expect(
      branchPages(PAGE_MESSAGES, none).map((page) => [
        page.title,
        page.latest?.version.version,
        page.latest?.madeAt.getDate(),
        page.earlier.map((one) => one.version.version),
        page.building,
      ]),
    ).toEqual([
      ["Naxos, seven days", 2, 4, [1], null],
      ["Greek islands quiz", 1, 3, [], null],
    ]);
    expect(branchPages(MESSAGES, none)).toEqual([]);
  });

  it("have the one being made first, with what is there of it", () => {
    const messages = [...PAGE_MESSAGES, message("p4", "ai")];
    const again = branchPages(messages, live(pageStarted("quiz", "Greek islands quiz")));
    expect(again.map((page) => [page.folder, page.latest?.version.version, page.building])).toEqual([
      ["quiz", 1, "Getting started"],
      ["naxos", 2, null],
    ]);
    const first = branchPages(messages, live(pageStarted("trips", "Trips")));
    expect(first[0]).toMatchObject({ folder: "trips", title: "Trips", latest: null, earlier: [] });
    const made = branchPages(messages, live(pageStarted("trips", "Trips"), pageReady("trips", "Trips", 1, 4)));
    expect(made[0]).toMatchObject({ folder: "trips", building: null, latest: { version: { version: 1 } } });
  });

  it("open from their rows, an earlier version too, and download from there", async () => {
    const { user, openPage, onClose } = setup({ messages: PAGE_MESSAGES });
    await user.click(button(/^Live pages/));
    const row = button(/^Naxos, seven days/);
    expect(row).toHaveTextContent("Naxos, seven days · 2 files · Version 2May 4");
    await user.click(row);
    expect(openPage).toHaveBeenLastCalledWith(V(3));
    // Beside the chat the panel is not closed from here: the page takes its place.
    expect(onClose).not.toHaveBeenCalled();

    // Only a page with more than one version has them.
    expect(within(panel()).getAllByRole("button", { name: /earlier version/ })).toHaveLength(1);
    expect(within(panel()).queryByRole("list", { name: /^Earlier versions/ })).toBeNull();
    await user.click(button("1 earlier version"));
    const earlier = within(panel()).getByRole("list", { name: "Earlier versions of Naxos, seven days" });
    await user.click(within(earlier).getByRole("button", { name: /^Version 1/ }));
    expect(openPage).toHaveBeenLastCalledWith(V(1));

    await user.click(button("Download Naxos, seven days (ZIP)"));
    expect(api.downloadLivePage).toHaveBeenCalledWith({ userId: "u", conversationId: "c", versionId: V(3) }, "naxos.zip");
  });

  it("say what the agent does on the one being made; there is nothing to open yet", async () => {
    const { user } = setup({ messages: [message("p4", "ai")], live: live(pageStarted("trips", "Trips")) });
    await user.click(button(/^Live pages/));
    expect(within(panel()).getByRole("listitem")).toHaveTextContent("Trips · Getting started");
    expect(within(panel()).queryByRole("button", { name: /^Trips/ })).toBeNull();
  });

  it("step aside for the page on a phone, and only inform while the conversation loads", async () => {
    mobile.value = true;
    const { user, openPage, onClose } = setup({ docked: false, messages: PAGE_MESSAGES });
    await user.click(button(/^Live pages/));
    await user.click(button(/^Greek islands quiz/));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(openPage).toHaveBeenCalledWith(V(2));
  });

  it("only inform while the conversation is not at hand", async () => {
    const { user } = setup({ messages: PAGE_MESSAGES, ownPages: false });
    await user.click(button(/^Live pages/));
    expect(within(panel()).queryByRole("button", { name: /^Greek islands quiz/ })).toBeNull();
    expect(within(panel()).queryByRole("button", { name: /^Download/ })).toBeNull();
  });
});

describe("the way back from a page", () => {
  type Props = { conversationId: string; pageOpen: boolean; slotTaken: boolean };
  const start = () => {
    const openPanel = vi.fn();
    const closePage = vi.fn();
    const closed: Props = { conversationId: "c", pageOpen: false, slotTaken: false };
    const hook = renderHook((props: Props) => usePanelPage({ ...props, openPanel, closePage }), { initialProps: closed });
    const open = (byPanel: boolean) => {
      act(() => hook.result.current.opening(byPanel));
      hook.rerender({ ...closed, pageOpen: true });
    };
    return { ...hook, openPanel, closePage, closed, open };
  };

  it("is there for a page the panel opened, and the browser's Back takes it", () => {
    const { result, rerender, openPanel, closed, open } = start();
    open(true);
    expect(result.current.back).toBe(openPanel);
    rerender(closed);
    expect(openPanel).toHaveBeenCalledTimes(1);
    // Once: the page opened next from its card has none.
    open(false);
    expect(result.current.back).toBeNull();
    rerender(closed);
    expect(openPanel).toHaveBeenCalledTimes(1);
  });

  it("is not taken by the X, another conversation, or what stands there instead", () => {
    const { result, rerender, openPanel, closePage, closed, open } = start();
    open(true);
    act(() => result.current.close());
    expect(closePage).toHaveBeenCalledTimes(1);
    rerender(closed);
    open(true);
    rerender({ ...closed, conversationId: "other" });
    rerender(closed);
    open(true);
    rerender({ ...closed, slotTaken: true });
    expect(openPanel).not.toHaveBeenCalled();
  });
});
