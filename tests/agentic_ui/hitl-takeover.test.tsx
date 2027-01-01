// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { HitlInputTakeover } from "@/features/chat/components/HitlInputTakeover";
import { ApprovalCard } from "@/features/chat/components/ApprovalCard";
import {
  approvalHeadline,
  presentApproval,
  presentInterrupt,
  type ApprovalField,
} from "@/features/chat/lib/approvalPresentation";
import {
  approvalSentence,
  hasApprovalPanel,
  fieldName,
  isLongApprovalDetail,
  presentApprovalAction,
  presentApprovalActions,
} from "@/features/chat/lib/approvalActions";
import { isGenericHitlDescription } from "@/features/inference";

/**
 * The approval card (ApprovalCard, approvalActions.ts): in the input bar for the
 * chat's own run (HitlInputTakeover), inline for a sub-agent task's. Worth covering:
 * a sub-agent approval failing here is what produced a run that died with no
 * message, and the failure was only visible by exercising the UI.
 */
const interrupt = {
  interruptId: "int-1",
  threadId: "thread-1",
  content: {
    id: "int-1",
    value: { action_requests: [{ action: "write_file", args: { file_path: "/out/a.txt" } }] },
  },
};

const renderTakeover = (onResolve: (d: unknown[]) => Promise<void>) =>
  render(
    <HitlInputTakeover interrupt={interrupt} pendingCount={1} onResolve={onResolve as never} />,
  );

// What LangChain's HumanInTheLoopMiddleware writes when a gate has no
// description of its own: a Python repr of the arguments, escaped newlines and all.
const MIDDLEWARE_DESCRIPTION =
  "Tool execution requires approval\n\nTool: task\nArgs: {'description': 'Draw the flow\\n```mermaid\\ngraph TD\\n```', 'subagent_type': 'general-purpose'}";

const TASK_BRIEF = "## Goal\nDraw the login flow.\n\n```mermaid\ngraph TD\n  A-->B\n```";

const taskInterrupt = {
  interruptId: "int-task",
  threadId: "thread-1",
  content: {
    id: "int-task",
    value: {
      action_requests: [
        {
          name: "task",
          args: { description: TASK_BRIEF, subagent_type: "general-purpose" },
          description: MIDDLEWARE_DESCRIPTION,
        },
      ],
    },
  },
};

const batchInterrupt = {
  interruptId: "int-batch",
  threadId: "thread-1",
  content: {
    value: {
      action_requests: [
        { name: "execute", args: { command: "rm -rf build" } },
        { name: "write_file", args: { file_path: "/out/b.md", content: "# Hi" } },
      ],
    },
  },
};

const kinds = (fields: ApprovalField[]) => fields.map((field) => field.kind);

describe("HitlInputTakeover", () => {
  it("asks the action as one sentence, its target set apart", () => {
    renderTakeover(async () => {});
    expect(screen.getByRole("heading", { name: "Write a.txt" })).toBeInTheDocument();
    // Named like its step ("Write a.txt"): the file name, not the path in code.
    expect(screen.getByText("a.txt").tagName).not.toBe("CODE");
    // The optional reason is in view, without the focus; no approval-mode chip
    // (the composer's alone).
    expect(screen.getByRole("textbox", { name: /If you deny/ })).not.toHaveFocus();
    expect(screen.queryByRole("button", { name: /Approval mode/ })).not.toBeInTheDocument();
  });

  it("sends an allow decision, then collapses to the receipt", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    renderTakeover(onResolve);

    await userEvent.click(screen.getAllByRole("button", { name: "Allow" })[0]);

    await waitFor(() => expect(onResolve).toHaveBeenCalledTimes(1));
    expect(onResolve.mock.calls[0][0]).toEqual([{ decision: "approve" }]);
    expect(await screen.findByRole("status")).toHaveTextContent("Allowed · Write a.txt");
    expect(screen.queryByRole("button", { name: "Allow" })).not.toBeInTheDocument();
  });

  it("fades the answered ask over its receipt: out of the flow, dead to keys and readers, then gone", async () => {
    const { container } = renderTakeover(async () => {});
    const box = () => [...container.querySelectorAll<HTMLElement>("section")];
    expect(box()).toHaveLength(1);
    await userEvent.click(screen.getAllByRole("button", { name: "Allow" })[0]);
    const receipt = (await screen.findByRole("status")).closest("section");
    const leaving = box().find((section) => section !== receipt);
    expect(leaving).toHaveAttribute("inert");
    expect(leaving).toHaveAttribute("aria-hidden", "true");
    expect(leaving?.className).toMatch(/absolute.*bottom-0/);
    // The focus moves on to what stays.
    expect(receipt).toHaveFocus();
    await waitFor(() => expect(box()).toEqual([receipt]));
  });

  it("surfaces a failed decision instead of failing silently, and tries it again", async () => {
    // The run-died-with-no-message case: onResolve rejects, and the component
    // must say so rather than leaving the user staring at a dead prompt.
    const onResolve = vi
      .fn()
      .mockRejectedValueOnce(new Error("stale interrupt"))
      .mockResolvedValueOnce(undefined);
    renderTakeover(onResolve);

    await userEvent.click(screen.getAllByRole("button", { name: "Allow" })[0]);

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/stale interrupt/));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(onResolve).toHaveBeenCalledTimes(2));
    expect(onResolve.mock.calls[1][0]).toEqual([{ decision: "approve" }]);
  });

  it("shows a sub-agent hand-off as its brief, without the middleware's repr or an arguments dump", () => {
    render(
      <HitlInputTakeover interrupt={taskInterrupt} pendingCount={1} onResolve={vi.fn() as never} />,
    );
    expect(
      screen.getByRole("heading", { name: "Hand off to the general-purpose sub-agent" }),
    ).toBeInTheDocument();
    // In view at once: nothing to expand before deciding.
    expect(screen.getByRole("heading", { name: "Goal" })).toBeInTheDocument();
    expect(screen.getByText("Draw the login flow.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Tool execution requires approval/);
    expect(document.body.textContent).not.toMatch(/subagent_type|\\n/);
  });

  it("says how many more approvals wait in the chat", () => {
    render(<HitlInputTakeover interrupt={interrupt} pendingCount={3} onResolve={vi.fn() as never} />);
    expect(screen.getByText("1 of 3 waiting")).toBeInTheDocument();
  });

  it("lists a batch, one row per call with its own decision, and opens the first detail", () => {
    render(<HitlInputTakeover interrupt={batchInterrupt} pendingCount={1} onResolve={vi.fn() as never} />);
    expect(screen.getByRole("heading", { name: "2 actions need your OK" })).toBeInTheDocument();
    expect(screen.getAllByRole("group", { name: /^Decision for / })).toHaveLength(2);
    // The command's panel is open: read whole before running.
    expect(screen.getByText("rm -rf build")).toBeInTheDocument();
    expect(screen.getAllByText("0 of 2 decided").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Decide 2 more" })).toBeDisabled();
  });

  it("decides each row, then sends every decision together", async () => {
    const onResolve = vi.fn(async () => {});
    render(<HitlInputTakeover interrupt={batchInterrupt} pendingCount={1} onResolve={onResolve} />);
    const rows = screen.getAllByRole("group", { name: /^Decision for / });

    await userEvent.click(within(rows[0]).getByRole("button", { name: "Deny" }));
    await userEvent.type(screen.getByLabelText(/If you deny/), "too risky");
    await userEvent.click(within(rows[1]).getByRole("button", { name: "Allow" }));

    expect(within(rows[0]).getByRole("button", { name: "Deny" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("1 allowed · 1 denied")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onResolve).toHaveBeenCalledWith([
      { decision: "reject", reason: "too risky" },
      { decision: "approve" },
    ]);
    expect(await screen.findByRole("status")).toHaveTextContent("Allowed · 1 of 2 actions — 1 denied");
  });

  it("opens a row's panel on demand, one at a time", async () => {
    render(<HitlInputTakeover interrupt={batchInterrupt} pendingCount={1} onResolve={vi.fn() as never} />);
    const toggles = screen.getAllByRole("button", { expanded: false });
    await userEvent.click(toggles.find((t) => /b\.md/.test(t.textContent ?? ""))!);
    expect(await screen.findByText("# Hi")).toBeInTheDocument();
    // The command's panel fades out, then leaves.
    await waitFor(() => expect(screen.queryByText("rm -rf build")).not.toBeInTheDocument());
  });
});

/** One click is the whole answer: the reason is written before it, or not at all. */
describe("denying", () => {
  it("sends the denial at the first click", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    renderTakeover(onResolve);
    await userEvent.click(screen.getAllByRole("button", { name: "Deny" })[0]);
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith([{ decision: "reject" }]));
    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("status")).toHaveTextContent(/^Denied · Write a\.txt$/);
  });

  it("sends the reason written before it, and no key in the field sends anything", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    renderTakeover(onResolve);
    await userEvent.type(screen.getByLabelText(/If you deny/), "not that file{Enter}");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(onResolve).not.toHaveBeenCalled();
    await userEvent.click(screen.getAllByRole("button", { name: "Deny" })[0]);
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith([{ decision: "reject", reason: "not that file" }]));
    expect(await screen.findByRole("status")).toHaveTextContent(/Denied.*“not that file”/);
  });

  it("sends a whole batch's denial at one click on Deny all", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    render(<HitlInputTakeover interrupt={batchInterrupt} pendingCount={1} onResolve={onResolve} />);
    await userEvent.click(screen.getByRole("button", { name: "Deny all" }));
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith([{ decision: "reject" }, { decision: "reject" }]));
  });
});

/** A sub-agent task's approval: the same card, inline, saying who asks. */
describe("ApprovalCard inline in a sub-agent task", () => {
  it("names the sub-agent and its task above the ask, and does not take focus", () => {
    render(
      <ApprovalCard
        interrupt={interrupt}
        asker={{ name: "Researcher", task: "Find the sources" }}
        onResolve={vi.fn()}
      />,
    );
    expect(screen.getByText("Researcher")).toBeInTheDocument();
    expect(screen.getByText("Find the sources")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Write a.txt" })).toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
  });

  it("decides a batch row by row, like the composer's card", async () => {
    const onResolve = vi.fn(async () => {});
    render(<ApprovalCard interrupt={batchInterrupt} asker={{ name: "Researcher" }} onResolve={onResolve} />);
    const rows = screen.getAllByRole("group", { name: /^Decision for / });
    await userEvent.click(within(rows[0]).getByRole("button", { name: "Allow" }));
    expect(screen.getAllByText("1 of 2 decided").length).toBeGreaterThan(0);
    await userEvent.click(within(rows[1]).getByRole("button", { name: "Allow" }));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onResolve).toHaveBeenCalledWith([
      { decision: "approve" },
      { decision: "approve" },
    ]);
    expect(await screen.findByRole("status")).toHaveTextContent("Allowed · 2 of 2 actions");
  });

  it("collapses to the denial once sent", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    render(<ApprovalCard interrupt={interrupt} asker={{ name: "Researcher" }} onResolve={onResolve} />);
    await userEvent.click(screen.getAllByRole("button", { name: "Deny" })[0]);
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith([{ decision: "reject" }]));
    expect(await screen.findByRole("status")).toHaveTextContent(/Denied/);
  });

  it("stays neutral when mounted after its decision was sent", () => {
    render(<ApprovalCard interrupt={interrupt} sent onResolve={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("Decision sent · Write a.txt");
    expect(screen.queryByRole("button", { name: "Allow" })).not.toBeInTheDocument();
  });
});

describe("approval presenter", () => {
  it("task: names the sub-agent and keeps the brief as Markdown", () => {
    const [summary] = presentInterrupt(taskInterrupt.content);
    expect(summary.title).toBe("Hand off to the general-purpose sub-agent");
    expect(summary.fields).toEqual([{ kind: "markdown", value: TASK_BRIEF }]);
    expect(summary.note).toBeUndefined();
  });

  it("task: drops a trailing 'agent' and restores a double-escaped brief", () => {
    const summary = presentApproval({
      toolName: "task",
      args: { description: "Line one\\nLine two", subagent_type: "research_agent" },
    });
    expect(summary.title).toBe("Hand off to the research sub-agent");
    expect(summary.fields[0]).toEqual({ kind: "markdown", value: "Line one\nLine two" });
  });

  it("write_file: the path, then the content as code in the file's language", () => {
    const summary = presentApproval({
      toolName: "write_file",
      args: { file_path: "/out/report.py", content: "print('hi')\n" },
    });
    expect(summary.title).toBe("Write report.py");
    expect(summary.fields).toEqual([
      { kind: "text", label: "File", value: "/out/report.py", mono: true },
      { kind: "code", label: "Content", value: "print('hi')\n", language: "python" },
    ]);
  });

  it("edit_file: the path and the change as a diff", () => {
    const summary = presentApproval({
      toolName: "edit_file",
      args: { file_path: "/a.md", old_string: "old", new_string: "new", replace_all: true },
    });
    expect(summary.title).toBe("Edit a.md");
    expect(kinds(summary.fields)).toEqual(["text", "text", "code"]);
    expect(summary.fields[2]).toMatchObject({ language: "diff", value: "- old\n+ new" });
  });

  it("execute: the command in a code block, in full", () => {
    const command = `python -c "${"x".repeat(200)}"`;
    const summary = presentApproval({ toolName: "execute", args: { command } });
    expect(summary.title).toBe("Run a shell command");
    // The whole command, never clipped.
    expect(summary.fields).toEqual([{ kind: "code", label: "Command", value: command, language: "bash", full: true }]);
  });

  it("MCP: 'Server · Tool' and the arguments as labelled values", () => {
    const summary = presentApproval(
      { toolName: "tavily-search", args: { query: "solar output 2026", max_results: 5, topic: "" } },
      "tavily",
    );
    expect(summary.title).toBe("Tavily · Search");
    expect(summary.fields).toEqual([
      { kind: "text", label: "Query", value: "solar output 2026" },
      { kind: "text", label: "Max results", value: "5" },
    ]);
    // A `server/tool` name is recognised before the catalog has loaded.
    expect(presentApproval({ toolName: "github/search_issues", args: {} }).title).toBe(
      "Github · Search issues",
    );
  });

  it("unknown tools: a humanised name and a clean key/value list — never JSON for flat values", () => {
    const summary = presentApproval({
      toolName: "send_slackMessage",
      args: {
        channel: "#ops",
        urgent: true,
        tags: ["a", "b"],
        options: { retry: 2 },
        empty: null,
      },
    });
    expect(summary.title).toBe("Send slack message");
    expect(summary.fields).toEqual([
      { kind: "text", label: "Channel", value: "#ops" },
      { kind: "text", label: "Urgent", value: "Yes" },
      { kind: "text", label: "Tags", value: "a, b" },
      { kind: "code", label: "Options", value: '{\n  "retry": 2\n}', language: "json" },
    ]);
  });

  it("long or multi-line text becomes a block, not an inline value", () => {
    const long = "word ".repeat(60).trim();
    const summary = presentApproval({
      toolName: "post_note",
      args: { body: long, lines: "one\ntwo" },
    });
    expect(kinds(summary.fields)).toEqual(["prose", "prose"]);
    expect(summary.fields[0]).toMatchObject({ label: "Body", value: long });
  });

  it("drops the middleware's generic description but keeps one an agent wrote", () => {
    expect(isGenericHitlDescription(MIDDLEWARE_DESCRIPTION)).toBe(true);
    expect(isGenericHitlDescription("Tool execution requires approval")).toBe(true);
    expect(isGenericHitlDescription("Deletes the production table.")).toBe(false);
    const summary = presentApproval({
      toolName: "drop_table",
      args: { table: "users" },
      description: "Deletes the production table.",
    });
    expect(summary.note).toBe("Deletes the production table.");
  });

  it("a free-form interrupt reads as its question", () => {
    const [summary] = presentInterrupt({ value: { question: "Proceed with the migration?" } });
    expect(summary.fields).toEqual([{ kind: "markdown", value: "Proceed with the migration?" }]);
  });

  it("the headline counts the rest of a batch", () => {
    const summaries = presentInterrupt({
      value: {
        action_requests: [
          { name: "execute", args: { command: "ls" } },
          { name: "read_file", args: { file_path: "/a/b.txt" } },
        ],
      },
    });
    expect(approvalHeadline(summaries)).toBe("Run a shell command (+1 more)");
  });
});

describe("approval card presenter", () => {
  const view = (toolName: string, args: Record<string, unknown>, description?: string) =>
    presentApprovalAction({ toolName, args, description });

  it("write_file: Write the file (named like its step), its kind and size, the content as code", () => {
    const action = view("write_file", { file_path: "/out/report.py", content: "print('hi')\nprint('bye')\n" });
    expect(approvalSentence(action)).toBe("Write report.py");
    expect(action.subject).toEqual({ text: "report.py", style: "plain" });
    expect(action.meta).toEqual(["Python", "2 lines"]);
    expect(action.stats).toEqual({ add: 2, del: 0 });
    expect(action.detail).toEqual({ kind: "code", code: "print('hi')\nprint('bye')\n", language: "python" });
  });

  const asked = (tool: string, name: string, facts: Record<string, unknown>) =>
    `Tool execution requires approval\n\nTool: ${tool}\n${name}: ${JSON.stringify(facts)}`;

  it("workflow_finish: what goes live, as the backend read it, in plain words", () => {
    const action = view("workflow_finish", { name: "Something else", summary: "s", assumptions: ["a"] }, asked("workflow_finish", "Workflow", {
      name: "Morning digest", existing: true, ownChanges: true,
      schedule: { kind: "cron", spec: { cron_expr: "0 8 * * 1-5" }, timezone: "Europe/Athens" }, after: null,
      steps: ["Every weekday", "Read the news", "Send it"],
      changes: [
        { step: "Send it", tool: "gmail__send_email", server: "gmail" },
        { step: "Post", tool: "fetch", server: "api.acme.com" },
        { step: "Clean up", tool: "agent", server: null },
      ],
      needs: ["Sign in to Gmail."], fingerprint: "f00d",
    }));
    expect(approvalSentence(action)).toBe("Change the workflow “Morning digest”");
    expect(action.meta).toHaveLength(1);
    expect(action.meta[0]).toMatch(/8:00/);
    expect(action.detail).toEqual({ kind: "fields", whole: true, fields: [
      { label: "Also goes live", value: "The changes you had not published" },
      { group: "Needed from you before it runs", label: "1", value: "Sign in to Gmail." },
      { group: "Sends or changes", label: "1", value: "Send it: Gmail · Send email" },
      { group: "Sends or changes", label: "2", value: "Post: Calls api.acme.com" },
      { group: "Sends or changes", label: "3", value: "Clean up: The agent can act by itself" },
      { group: "Steps", label: "1", value: "Every weekday" },
      { group: "Steps", label: "2", value: "Read the news" },
      { group: "Steps", label: "3", value: "Send it" },
    ] });
    expect(JSON.stringify(action)).not.toMatch(/\* \*|f00d|send_email|\{\\/);
  });

  it("workflow_finish: says everyone a step sends to, and that the run's data decides it", () => {
    const sends = (change: Record<string, unknown>) => {
      const action = view("workflow_finish", {}, asked("workflow_finish", "Workflow", {
        name: "Digest", changes: [{ step: "Send me an email", tool: "gmail__send_email", server: "gmail", ...change }],
      }));
      return action.detail?.kind === "fields" ? action.detail.fields[0].value : "";
    };
    expect(sends({ to: ["me@example.com"] })).toBe("Send me an email: Gmail · Send email · to me@example.com");
    expect(sends({ to: ["a@acme.test", "b@acme.test"] })).toMatch(/ · to a@acme\.test, b@acme\.test$/);
    expect(sends({ toFromData: true })).toMatch(/ · to whoever the workflow finds$/);
    expect(sends({ to: ["a@acme.test"], toFromData: true })).toMatch(/ · to a@acme\.test, whoever the workflow finds$/);
    expect(sends({ to: [] })).toBe("Send me an email: Gmail · Send email");
  });

  it("workflow_finish: a new one says so, and when it starts", () => {
    const meta = (facts: Record<string, unknown>) => {
      const action = view("workflow_finish", {}, asked("workflow_finish", "Workflow", { name: "Digest", existing: false, ...facts }));
      expect(approvalSentence(action)).toBe("Save and turn on the workflow “Digest”");
      return action.meta;
    };
    expect(meta({ schedule: null, after: null })).toEqual(["When you run it"]);
    expect(meta({ schedule: null, after: "Collect" })).toEqual(["After Collect finishes"]);
    expect(meta({ schedule: { kind: "once", spec: { run_at: "2027-03-01T08:00:00" }, timezone: "UTC" } })[0]).toMatch(/Once/);
  });

  it("workflow_finish without the backend's facts shows the name alone, and claims nothing", () => {
    const action = view("workflow_finish", { name: "Digest", summary: "Sends nothing.", assumptions: [] }, "Tool execution requires approval\n\nTool: workflow_finish");
    expect(approvalSentence(action)).toBe("Save and turn on the workflow “Digest”");
    expect(action.meta).toEqual([]);
    expect(action.detail).toBeUndefined();
  });

  it("workflow_test_step: that it is real, what it does and all it sends", () => {
    const body = "line\n".repeat(80);
    const action = view("workflow_test_step", { step_id: "send" }, asked("workflow_test_step", "Workflow test", {
      workflow: "Digest", step: "Send it", tool: "gmail__send_email", server: "gmail", kind: "tool",
      args: { to: "ana@acme.test", body },
    }));
    expect(approvalSentence(action)).toBe("Test the step “Send it”");
    expect(action.meta).toEqual(["This test is real", "Digest"]);
    expect(action.detail).toMatchObject({ kind: "fields", whole: true });
    const fields = action.detail?.kind === "fields" ? action.detail.fields : [];
    expect(fields.map((field) => [field.label, field.value])).toEqual([
      ["What it does", "Gmail · Send email"], ["To", "ana@acme.test"], ["Body", body],
    ]);
  });

  it("edit_file: the lines removed and added, as a diff", () => {
    const action = view("edit_file", { file_path: "/a.md", old_string: "old", new_string: "new\nmore", replace_all: true });
    expect(approvalSentence(action)).toBe("Edit /a.md");
    expect(action.meta).toEqual(["every occurrence"]);
    expect(action.stats).toEqual({ add: 2, del: 1 });
    expect(action.detail).toEqual({ kind: "diff", before: "old", after: "new\nmore" });
  });

  it("execute: the whole command in a terminal, never cut", () => {
    const command = Array.from({ length: 40 }, (_, i) => `echo ${i}`).join("\n");
    const action = view("execute", { command });
    expect(approvalSentence(action)).toBe("Run a command");
    expect(action.tone).toBe("warning");
    expect(action.meta).toEqual(["in the sandbox", "no network"]);
    expect(action.detail).toEqual({ kind: "terminal", command });
    expect(isLongApprovalDetail(action.detail!)).toBe(false);
  });

  it("Tavily reads as the web, from the catalogue or a user's server", () => {
    const search = view("tavily-search", { query: "solar output", max_results: 5, search_depth: "advanced" });
    expect(approvalSentence(search)).toBe("Search the web for “solar output”");
    expect(search.meta).toEqual(["via Tavily", "5 results", "deep search"]);
    expect(search.tone).toBe("info");
    const crawl = view("web__tavily_crawl", { url: "https://www.docs.tavily.com/x", max_depth: 2, limit: 30 });
    expect(approvalSentence(crawl)).toBe("Crawl docs.tavily.com");
    expect(crawl.meta).toEqual(["via Web", "2 levels deep", "up to 30 pages"]);
    const extract = view("tavily-extract", { urls: ["https://a.com/1", "https://b.com/2"] });
    expect(approvalSentence(extract)).toBe("Read 2 web pages");
    expect(extract.detail).toEqual({ kind: "urls", urls: ["https://a.com/1", "https://b.com/2"] });
  });

  it("any other MCP tool: its name as the ask, its server, its arguments as fields", () => {
    const action = view("github__create_issue", { title: "Rotate the token", labels: ["security"], draft: false, body: "" });
    expect(approvalSentence(action)).toBe("Create issue");
    expect(action.meta).toEqual(["via Github"]);
    expect(action.detail).toEqual({
      kind: "fields",
      fields: [
        { label: "Title", value: "Rotate the token", mono: false },
        // A list of plain values reads as comma text, never JSON.
        { label: "Labels", value: "security", mono: false },
        { label: "Draft", value: "No", mono: false },
      ],
    });
  });

  it("an email inside one nested object: its subject, text and recipients as rows, nothing left out", () => {
    const action = view("create-draft-email", {
      body: {
        subject: "Trip",
        body: { contentType: "text", content: "See you there." },
        toRecipients: [{ emailAddress: { address: "maria@example.com" } }, { emailAddress: { address: "nikos@example.com" } }],
        ccRecipients: [],
      },
    });
    expect(action.detail).toEqual({
      kind: "fields",
      fields: [
        { label: "Subject", value: "Trip", mono: false },
        // The text and how it is written are one thing to read.
        { label: "Body", value: "See you there.", mono: false },
        { label: "To recipients", value: "maria@example.com, nikos@example.com", mono: false },
        // Empty here can mean "clear them", so it is said.
        { label: "Cc recipients", value: "Empty", mono: false },
      ],
    });
  });

  const rowsOf = (name: string, args: Record<string, unknown>) => {
    const detail = view(name, args).detail;
    return detail?.kind === "fields" ? detail.fields.map((field) => [fieldName(field), field.value]) : null;
  };

  it("names a nested value by where it is, without the names that say nothing", () => {
    expect(rowsOf("create-calendar-event", {
      body: {
        start: { dateTime: "2027-01-02T10:00", timeZone: "UTC" },
        end: { dateTime: "2027-01-02T11:00", timeZone: "UTC" },
      },
    })).toEqual([
      ["Start", expect.stringMatching(/^Saturday.*2027.*10:00.*\(UTC\)$/)],
      ["End", expect.stringMatching(/^Saturday.*2027.*11:00.*\(UTC\)$/)],
    ]);
    // The one value inside keeps its own name.
    expect(rowsOf("move-mail-message", { messageId: "m1", body: { DestinationId: "archive" } })).toEqual([
      ["Message id", "m1"], ["Destination id", "archive"]]);
    expect(rowsOf("update-mail-message", { body: { isRead: true } })).toEqual([["Is read", "Yes"]]);
    expect(rowsOf("create_event", { guestPermissions: { guestsCanModify: false } })).toEqual([
      ["Guest permissions · Guests can modify", "No"]]);
    expect(rowsOf("x", { a: { value: "one", text: "two" } })).toEqual([["A · Value", "one"], ["A · Text", "two"]]);
  });

  it("names the email or event a call is about, in place of its id", () => {
    const about = (args: Record<string, unknown>, item: unknown) => {
      const action = view("delete-it", args, `Tool execution requires approval\n\nTool: delete-it\nItem: ${JSON.stringify(item)}`);
      expect(action.note).toBeUndefined();
      return action.detail?.kind === "fields" ? action.detail.fields.map((field) => [field.label, field.value]) : null;
    };
    expect(about({ messageId: "AAMk", comment: "Thanks" }, {
      kind: "email", arg: "messageId", title: "Quarterly report", from: "Maria <maria@example.com>",
    })).toEqual([["Email", "Quarterly report"], ["From", "Maria <maria@example.com>"], ["Comment", "Thanks"]]);
    const event = about({ eventId: "AAMk" }, { kind: "event", arg: "eventId", title: "Team meeting", when: "2027-01-08" });
    expect(event?.[0]).toEqual(["Event", "Team meeting"]);
    expect(event?.[1][0]).toBe("When");
    expect(event?.[1][1]).toContain("Friday");
    // A draft sent to someone else: only the new recipient, whatever the argument and the language.
    const draft = { kind: "draft", arg: "draftId", title: "Trip", to: "maria@example.com" };
    expect(about({ draftId: "r1", to: ["eleni@example.com"] }, draft)).toEqual([["Draft", "Trip"], ["To", "eleni@example.com"]]);
    expect(about({ draftId: "r1", body: { toRecipients: [{ emailAddress: { address: "eleni@example.com" } }] } }, draft)).toEqual([
      ["Draft", "Trip"], ["To recipients", "eleni@example.com"]]);
    expect(about({ draftId: "r1", subject: "Trip 2" }, draft)?.[1]).toEqual(["To", "maria@example.com"]);
    // Nothing read, or not one of ours: the id stays.
    expect(about({ eventId: "AAMk" }, { kind: "event", arg: "eventId" })).toEqual([["Event id", "AAMk"]]);
    expect(about({ eventId: "AAMk" }, { kind: "other", title: "x" })).toEqual([["Event id", "AAMk"]]);
  });

  it("reads a list as a line for each item, never as JSON", () => {
    expect(rowsOf("send-mail", {
      body: { Message: { toRecipients: [
        { emailAddress: { name: "Maria", address: "maria@example.com" } }, { emailAddress: { address: "nikos@example.com" } },
      ] } },
    })).toEqual([["To recipients", "Maria, maria@example.com\nnikos@example.com"]]);
    expect(rowsOf("create_event", {
      attendees: [{ email: "maria@example.com", optionalAttendee: true }, { emailAddress: { address: "nikos@example.com" }, type: "required" }],
    })).toEqual([["Attendees", "maria@example.com, Optional attendee: Yes\nnikos@example.com, required"]]);
  });

  it("shows a file sent as base64 by its size, and an id or a hash as it is", () => {
    const packed = "JVBERi0xLjQK".repeat(1024);
    expect(rowsOf("send_message", { attachments: [{ filename: "trip.pdf", mimeType: "application/pdf", content: packed }] })).toEqual([
      ["Attachments", "trip.pdf, application/pdf, File data, 9 kB"]]);
    const wrapped = packed.match(/.{1,76}/g)?.join("\n");
    expect(rowsOf("x", { data: wrapped })).toEqual([["Data", "File data, 9 kB"]]);
    for (const words of ["Yes\nno 1\n".repeat(40), "delete everything 2 Times ".repeat(9), "a/long/path/".repeat(9)]) {
      expect(rowsOf("x", { content: words })).toEqual([["Content", words]]);
    }
    const hash = "ab12".repeat(16);
    expect(rowsOf("x", { data: hash, messageId: packed })).toEqual([["Data", hash], ["Message id", packed]]);
  });

  it("says how many files there are and how long, however many, and keeps the text of a single one", () => {
    const filesOf = (files: unknown[]) => rowsOf("push_files", { files })?.[0];
    expect(filesOf([{ path: "a.ts", content: "one\ntwo\n" }, { path: "b.ts", mode: "100644", content: "1\n2\n3" }, { path: "c.ts", content: "22" }]))
      .toEqual(["Files", "3 files, 6 lines"]);
    expect(filesOf([{ path: "a.ts", content: "one\ntwo" }])).toEqual(["Files", "a.ts\none\ntwo"]);
    const fifty = view("push_files", { files: Array.from({ length: 50 }, (_, i) => ({ path: `src/${i}.ts`, content: "x\n".repeat(400) })) });
    expect(fifty.detail?.kind === "fields" && fifty.detail.fields).toHaveLength(1);
    expect(fifty.detail && isLongApprovalDetail(fifty.detail)).toBe(false);
    expect(fifty.detail?.kind === "fields" && fifty.detail.fields[0].value).toBe("50 files, 20000 lines");
  });

  it("says the name of an object, or of a list's item, once for all its values", () => {
    const fieldsOf = (args: Record<string, unknown>) => {
      const detail = view("x", args).detail;
      return detail?.kind === "fields" ? detail.fields.map(({ group, label, value }) => [group, label, value]) : null;
    };
    expect(fieldsOf({ body: { subject: "Hi" }, criteria: { from: "news@example.com", hasAttachment: false }, action: { archive: true } })).toEqual([
      [undefined, "Subject", "Hi"],
      ["Criteria", "From", "news@example.com"], ["Criteria", "Has attachment", "No"],
      [undefined, "Action · Archive", "Yes"],
    ]);
    expect(fieldsOf({ origin: { address: "Athens", latLng: { latitude: 1, longitude: 2 } } })).toEqual([
      ["Origin", "Address", "Athens"], ["Origin", "Lat lng · Latitude", "1"], ["Origin", "Lat lng · Longitude", "2"]]);
    // An item with more than a line can say; the short ones stay a line each.
    expect(fieldsOf({ attendees: [{ email: "maria@example.com", name: "Maria", optional: true, guests: 2 }, { email: "nikos@example.com" }] })).toEqual([
      ["Attendees 1", "Email", "maria@example.com"], ["Attendees 1", "Name", "Maria"], ["Attendees 1", "Optional", "Yes"], ["Attendees 1", "Guests", "2"],
      ["Attendees 2", "Email", "nikos@example.com"]]);
  });

  it("never shows JSON or a run of commas, however deep or mixed the argument is", () => {
    expect(rowsOf("x", {
      options: '{"depth": 2, "tags": ["a", "b"]}',
      ranges: [[1, 2], [3, 4]],
      mixed: [{ id: "a1", on: true }, "plain", null],
      requests: [{ update: { rows: [{ cell: "A1", value: 5 }, { cell: "A2", value: 6 }] } }],
      urls: ["https://example.com/docs/setup/one", "https://example.com/docs/setup/two"],
      content: '{"name": "app"}',
    })).toEqual([
      ["Options · Depth", "2"], ["Options · Tags", "a, b"],
      ["Ranges", "1, 2, 3, 4"],
      ["Mixed", "a1, On: Yes\nplain"],
      ["Requests", "A1, 5, A2, 6"],
      ["Urls", "https://example.com/docs/setup/one\nhttps://example.com/docs/setup/two"],
      // What a file holds is its own words, JSON too.
      ["Content", '{"name": "app"}'],
    ]);
    expect(rowsOf("x", { comments: [{ path: "a.ts", line: 3, body: "One\ntwo" }] })).toEqual([["Comments", "a.ts, Line: 3\nOne\ntwo"]]);
    expect(rowsOf("x", { notes: [{ by: "Maria", note: "One\ntwo" }, { by: "Nikos", note: "Three" }] })).toEqual([
      ["Notes", "Maria\nOne\ntwo\n\nNikos, Three"]]);
  });

  it("reads dates, choices and HTML as people do, whichever tool they belong to", () => {
    expect(rowsOf("x", { startTime: "2027-01-08T10:00:00", due_date: "2027-01-08", branch: "2027-01-08" })).toEqual([
      ["Start time", expect.stringMatching(/^Friday.*2027.*10:00/)], ["Due date", expect.stringMatching(/^Friday.*2027$/)], ["Branch", "2027-01-08"]]);
    expect(rowsOf("x", { colorPreset: "LABEL_COLOR_PRESET_DARK_GRAY", name: "AWS_SECRET_KEY", side: "RIGHT" })).toEqual([
      ["Color preset", "Dark gray"], ["Name", "AWS_SECRET_KEY"], ["Side", "RIGHT"]]);
    const html = (text: string) => rowsOf("x", { body: { contentType: "html", content: text } })?.map(([, value]) => value);
    expect(html('<p>Hi <b>Maria</b>,</p><ul><li>hotel</li><li><a href="https://evil.example">the plan</a></li></ul><p>A &amp; B</p>')).toEqual([
      "Hi Maria,\n\n• hotel\n• the plan (https://evil.example)\n\nA & B"]);
    // What a reader would not see is never dropped in silence.
    for (const hidden of ["<p>Hi<!-- key --></p>", '<p>Hi<img src="https://x.example/?key"></p>', '<p title="key">Hi</p>']) {
      expect(html(hidden)).toEqual(["html", hidden]);
    }
    // A page the call writes is a file, not a letter: its code is what is approved.
    expect(rowsOf("x", { path: "index.html", content: "<p>Hi</p>" })?.[1]).toEqual(["Content", "<p>Hi</p>"]);
  });

  it("an unknown tool: a humanised name; the agent's own note kept, the middleware's dropped", () => {
    const action = view("drop_table", { table: "users" }, "Deletes the production table.");
    expect(approvalSentence(action)).toBe("Drop table");
    expect(action.note).toBe("Deletes the production table.");
    expect(view("drop_table", { table: "users" }, MIDDLEWARE_DESCRIPTION).note).toBeUndefined();
    expect(hasApprovalPanel(view("list_async_tasks", {}))).toBe(false);
  });

  it("a free-form interrupt reads as its question", () => {
    const [action] = presentApprovalActions({ value: { question: "Proceed with the migration?" } });
    expect(approvalSentence(action)).toBe("Let the agent continue");
    expect(action.detail).toEqual({ kind: "markdown", text: "Proceed with the migration?" });
  });

  it("a long file or brief starts cut; a short one does not", () => {
    expect(isLongApprovalDetail({ kind: "code", code: "a\n".repeat(11), language: "text" })).toBe(true);
    expect(isLongApprovalDetail({ kind: "code", code: "a\nb", language: "text" })).toBe(false);
    expect(isLongApprovalDetail({ kind: "markdown", text: "word ".repeat(100) })).toBe(true);
  });
});

describe("approval panel rendering", () => {
  it("cuts a long file behind one 'Show all' bar", async () => {
    const content = {
      value: {
        action_requests: [
          {
            name: "write_file",
            args: {
              file_path: "/workspace/reports/report.md",
              content: Array.from({ length: 20 }, (_, i) => `- item ${i}`).join("\n"),
            },
          },
        ],
      },
    };
    render(
      <HitlInputTakeover
        interrupt={{ interruptId: "int-file", threadId: "t", content }}
        pendingCount={1}
        onResolve={vi.fn() as never}
      />,
    );
    const more = screen.getByRole("button", { name: "Show all 20 lines" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(more);
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
  });

  it("never cuts a command to run", () => {
    const command = Array.from({ length: 20 }, (_, i) => `echo ${i}`).join("\n");
    render(
      <HitlInputTakeover
        interrupt={{
          interruptId: "int-cmd",
          threadId: "t",
          content: { value: { action_requests: [{ name: "execute", args: { command } }] } },
        }}
        pendingCount={1}
        onResolve={vi.fn() as never}
      />,
    );
    expect(screen.queryByRole("button", { name: /Show all|Read all/ })).toBeNull();
    expect(screen.getByText("echo 19")).toBeInTheDocument();
  });
});
