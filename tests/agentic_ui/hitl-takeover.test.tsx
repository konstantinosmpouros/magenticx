// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { HitlInputTakeover } from "@/features/chat/components/HitlInputTakeover";
import { HitlInterruptCard } from "@/features/chat/components/message_parts/HitlInterruptCard";
import {
  approvalHeadline,
  approvalQuestion,
  presentApproval,
  presentInterrupt,
  type ApprovalField,
} from "@/features/chat/lib/approvalPresentation";
import { isGenericHitlDescription } from "@/features/inference";

/**
 * The approval surface. Worth covering before the ChatPage restructure moves it:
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

const kinds = (fields: ApprovalField[]) => fields.map((field) => field.kind);

describe("HitlInputTakeover", () => {
  it("asks the action as a question, its target in view", () => {
    renderTakeover(async () => {});
    expect(screen.getByRole("heading", { name: "Write a.txt?" })).toBeInTheDocument();
    expect(screen.getByText("Needs your approval")).toBeInTheDocument();
    expect(screen.getByText("/out/a.txt")).toBeInTheDocument();
    // No reason field until Reject is pressed.
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("sends an approve decision, then collapses to the result", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    renderTakeover(onResolve);

    await userEvent.click(screen.getByRole("button", { name: /approve/i }));

    await waitFor(() => expect(onResolve).toHaveBeenCalledTimes(1));
    expect(onResolve.mock.calls[0][0]).toEqual([{ decision: "approve", reason: undefined }]);
    expect(await screen.findByRole("status")).toHaveTextContent("Approved");
    expect(screen.queryByRole("button", { name: /approve/i })).not.toBeInTheDocument();
  });

  it("surfaces a failed decision instead of failing silently, and tries it again", async () => {
    // The run-died-with-no-message case: onResolve rejects, and the component
    // must say so rather than leaving the user staring at a dead prompt.
    const onResolve = vi
      .fn()
      .mockRejectedValueOnce(new Error("stale interrupt"))
      .mockResolvedValueOnce(undefined);
    renderTakeover(onResolve);

    await userEvent.click(screen.getByRole("button", { name: /approve/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/stale interrupt/));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(onResolve).toHaveBeenCalledTimes(2));
    expect(onResolve.mock.calls[1][0]).toEqual([{ decision: "approve", reason: undefined }]);
  });

  it("shows a sub-agent hand-off as its brief, without the middleware's repr or an arguments dump", () => {
    render(
      <HitlInputTakeover interrupt={taskInterrupt} pendingCount={1} onResolve={vi.fn() as never} />,
    );
    expect(
      screen.getByRole("heading", { name: "Hand off to the general-purpose sub-agent?" }),
    ).toBeInTheDocument();
    // In view at once: nothing to expand before deciding.
    expect(screen.getByRole("heading", { name: "Goal" })).toBeInTheDocument();
    expect(screen.getByText("Draw the login flow.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Tool execution requires approval/);
    expect(document.body.textContent).not.toMatch(/Arguments/i);
    expect(document.body.textContent).not.toMatch(/subagent_type|\\n/);
  });

  it("titles each card of a batch by what it does", () => {
    const batch = {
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
    render(<HitlInputTakeover interrupt={batch} pendingCount={1} onResolve={vi.fn() as never} />);
    expect(screen.getByRole("heading", { name: "Run a shell command?" })).toBeInTheDocument();
    expect(screen.getByText("rm -rf build")).toBeInTheDocument();
  });

  it("steps through a batch, then sends every decision together", async () => {
    const batch = {
      interruptId: "int-batch-2",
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
    const onResolve = vi.fn(async () => {});
    render(<HitlInputTakeover interrupt={batch} pendingCount={1} onResolve={onResolve} />);
    expect(screen.getByText("2 actions to review")).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    // Nothing to send until each action is decided.
    expect(screen.queryByRole("button", { name: /Send decisions/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Reject/ }));
    await userEvent.type(screen.getByLabelText(/Tell the agent why/), "too risky");
    await userEvent.click(screen.getByRole("button", { name: "Send rejection" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Write b.md?" })).toBeInTheDocument(),
    );
    await userEvent.click(screen.getByRole("button", { name: /^Approve$/ }));

    expect(screen.getByRole("tab", { name: /Action 1: .*\(rejected\)/ })).toBeInTheDocument();
    expect(screen.getByText(/1 approved · 1 rejected/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Send decisions/ }));
    expect(onResolve).toHaveBeenCalledWith([
      { decision: "reject", reason: "too risky" },
      { decision: "approve", reason: undefined },
    ]);
  });
});

/**
 * Regression: Enter in the reason field used to APPROVE the action, even with
 * the field labelled for a rejection. A reason field never approves: Enter is a
 * newline, Ctrl/Cmd+Enter sends the rejection, Escape goes back.
 */
describe("the reject reason field", () => {
  const openReject = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Reject" }));
    const field = screen.getByLabelText(/Tell the agent why/);
    expect(field).toHaveFocus();
    return field;
  };

  it("Enter inserts a newline and sends nothing", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    renderTakeover(onResolve);
    const field = await openReject();

    await userEvent.type(field, "too long{Enter}keep it short");
    await userEvent.keyboard("{Enter}");

    expect(onResolve).not.toHaveBeenCalled();
    expect(field).toHaveValue("too long\nkeep it short\n");
    expect(screen.queryByRole("button", { name: /approve/i })).not.toBeInTheDocument();
  });

  it("Ctrl+Enter sends the rejection with the reason", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    renderTakeover(onResolve);
    const field = await openReject();

    await userEvent.type(field, "not that file");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");

    await waitFor(() => expect(onResolve).toHaveBeenCalledTimes(1));
    expect(onResolve).toHaveBeenCalledWith([{ decision: "reject", reason: "not that file" }]);
    expect(await screen.findByRole("status")).toHaveTextContent(/Rejected.*“not that file”/);
  });

  it("Cmd+Enter sends it too, and an empty reason reads as none given", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    renderTakeover(onResolve);
    await openReject();

    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");

    await waitFor(() =>
      expect(onResolve).toHaveBeenCalledWith([{ decision: "reject", reason: undefined }]),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("No reason given");
  });

  it("Escape and Back go back to the choice, focus on Reject, nothing sent", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    renderTakeover(onResolve);

    await openReject();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "Reject" })).toHaveFocus());

    await openReject();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Reject" })).toHaveFocus());

    expect(onResolve).not.toHaveBeenCalled();
  });

  it("in a batch, Enter decides nothing and Ctrl+Enter rejects the card", async () => {
    const batch = {
      interruptId: "int-batch-keys",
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
    render(<HitlInputTakeover interrupt={batch} pendingCount={1} onResolve={vi.fn()} />);
    const field = await openReject();

    await userEvent.type(field, "no{Enter}");
    expect(screen.getByRole("tab", { name: /^Action 1: [^(]*$/ })).toBeInTheDocument();

    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /Action 1: .*\(rejected\)/ })).toBeInTheDocument(),
    );
    expect(screen.getByRole("tab", { name: /^Action 2: [^(]*$/ })).toBeInTheDocument();
  });

  it("in a task's approval card, Enter never approves either", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    render(<HitlInterruptCard interrupt={interrupt} resolved={false} onResolve={onResolve} />);
    const field = await openReject();

    await userEvent.type(field, "wrong folder{Enter}");
    expect(onResolve).not.toHaveBeenCalled();

    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith("reject", "wrong folder"));
  });
});

describe("HitlInterruptCard", () => {
  it("collapses to the rejection and its reason once resolved", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <HitlInterruptCard interrupt={interrupt} resolved={false} onResolve={onResolve} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Reject" }));
    await userEvent.type(screen.getByLabelText(/Tell the agent why/), "use /tmp");
    await userEvent.click(screen.getByRole("button", { name: "Send rejection" }));
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith("reject", "use /tmp"));

    rerender(
      <HitlInterruptCard interrupt={interrupt} resolved resolution="rejected" onResolve={onResolve} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(/Rejected.*“use \/tmp”/);
  });

  it("stays neutral while the log has not resolved the decision", () => {
    render(<HitlInterruptCard interrupt={interrupt} resolved onResolve={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent(/Decision sent.*Write a\.txt/);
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

  it("asks each action as a question", () => {
    const ask = (toolName: string, args: Record<string, unknown> = {}, serverId?: string) =>
      approvalQuestion(presentApproval({ toolName, args }, serverId));
    expect(ask("write_file", { file_path: "/w/report.md" })).toBe("Write report.md?");
    expect(ask("execute", { command: "ls" })).toBe("Run a shell command?");
    expect(ask("tavily-search", { query: "x" }, "tavily")).toBe("Use Tavily · Search?");
    expect(approvalQuestion(presentApproval({ args: {} }))).toBe("Let the agent continue?");
    expect(approvalQuestion(undefined)).toBe("Let the agent continue?");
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

describe("approval summary rendering", () => {
  it("clamps a long brief behind one toggle", async () => {
    const long = Array.from({ length: 30 }, (_, i) => `Step ${i + 1}: do the thing.`).join("\n\n");
    const content = {
      value: {
        action_requests: [{ name: "task", args: { description: long, subagent_type: "writer" } }],
      },
    };
    render(
      <HitlInputTakeover
        interrupt={{ interruptId: "int-long", threadId: "t", content }}
        pendingCount={1}
        onResolve={vi.fn() as never}
      />,
    );
    // One toggle for the whole preview, not one per block.
    expect(screen.getAllByRole("button", { name: /Show more|Show full file/ })).toHaveLength(1);
    const more = screen.getByRole("button", { name: "Show more" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(more);
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("offers a long file's content as 'Show full file'", () => {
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
    expect(screen.getByText("/workspace/reports/report.md")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show full file" })).toBeInTheDocument();
  });

  it("never clamps a command to run", () => {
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
    expect(screen.queryByRole("button", { name: /Show more|Show full file/ })).toBeNull();
  });
});
