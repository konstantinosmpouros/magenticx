// @vitest-environment happy-dom
/**
 * MCP tools the UI has no view made for: a JSON result shown as rows (also when
 * the bridge cut it mid-way), and the server behind a tool named on the
 * approval card from the user's server list.
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { HitlInputTakeover } from "@/features/chat/components/HitlInputTakeover";
import { ToolCallArgsView, ToolCallResultView } from "@/features/chat/components/message_parts/ToolCallViews";
import { findRecordList, parseJsonResult, recordRow } from "@/features/chat/lib/jsonResult";
import { findMcpToolOrigin, toolPrefix } from "@/features/chat/lib/mcpToolDirectory";
import { presentApprovalAction } from "@/features/chat/lib/approvalActions";
import type { McpServersResponse, TimelineToolExecution } from "@/shared/lib/types";

const repo = (i: number) => ({
  id: i,
  full_name: `octo/repo-${i}`,
  html_url: `https://github.com/octo/repo-${i}`,
  url: `https://api.github.com/repos/octo/repo-${i}`,
  description: `Repo **${i}**`,
  language: "Go",
  stargazers_count: 1200 + i,
  owner: { login: "octo" },
  updated_at: "2026-12-03T06:04:21Z",
});

const searchResult = JSON.stringify({ total_count: 7459, incomplete_results: false, items: [0, 1, 2, 3].map(repo) });

describe("parseJsonResult", () => {
  it("reads whole JSON as it is", () => {
    expect(parseJsonResult(searchResult)).toEqual({ value: JSON.parse(searchResult), repaired: false });
  });

  it("repairs JSON cut inside an item, keeping the items that arrived whole", () => {
    const cut = searchResult.slice(0, searchResult.indexOf("repo-2") + 3);
    const parsed = parseJsonResult(cut);
    expect(parsed?.repaired).toBe(true);
    const list = findRecordList(parsed?.value, true);
    expect(list?.items.map((item) => item.full_name)).toEqual(["octo/repo-0", "octo/repo-1"]);
    expect(list?.total).toBe(7459);
  });

  it("repairs a cut bare list and a cut inside a string", () => {
    const list = JSON.stringify([{ a: "one" }, { a: "two, three" }]);
    const parsed = parseJsonResult(list.slice(0, list.indexOf("three")));
    expect(parsed?.value).toEqual([{ a: "one" }]);
  });

  it("is null for text and bare values", () => {
    expect(parseJsonResult("Issue moved to Done.")).toBeNull();
    expect(parseJsonResult("42")).toBeNull();
    expect(parseJsonResult(undefined)).toBeNull();
  });
});

describe("recordRow", () => {
  it("titles, links and sums up a record from the names APIs share", () => {
    expect(recordRow(repo(7), 0)).toEqual({
      title: "octo/repo-7",
      href: "https://github.com/octo/repo-7",
      text: "Repo 7",
      facts: ["Go", "★ 1,207", "updated 3 Dec 2026"],
    });
  });

  it("names the assignee and a nested state, and falls back to a first value", () => {
    const row = recordRow({ identifier: "PLAT-1", title: "Fix it", state: "Todo", assignee: { name: "Maria" } }, 0);
    expect(row.title).toBe("Fix it");
    expect(row.facts).toEqual(["Todo", "Maria"]);
    expect(recordRow({ weird: "value" }, 2).title).toBe("value");
  });
});

const tool = (name: string, result: string, truncated = false) =>
  ({ id: "t1", toolCallId: "c1", name, argsText: "{}", state: "output-available", result, resultTruncated: truncated }) as unknown as TimelineToolExecution;

describe("a JSON result with no view of its own", () => {
  it("shows a list as rows with safe links, never the JSON", () => {
    render(<ToolCallResultView tool={tool("search_repositories", searchResult.slice(0, searchResult.indexOf("repo-2") + 3), true)} args={{}} />);
    expect(screen.getByText("7,459 results · showing 2")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "octo/repo-0" });
    expect(link).toHaveAttribute("href", "https://github.com/octo/repo-0");
    expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
    expect(screen.getByText(/Result cut for display after 2 items/)).toBeInTheDocument();
    expect(screen.queryByText(/"total_count"/)).not.toBeInTheDocument();
  });

  it("never links a non-http URL", () => {
    render(<ToolCallResultView tool={tool("x", JSON.stringify([{ name: "bad", url: "javascript:alert(1)" }]))} args={{}} />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("bad")).toBeInTheDocument();
  });
});

describe("the arguments of a tool with no view of its own", () => {
  it("are labelled values, unset options left out, never JSON", () => {
    const args = { query: "mcp gateway", max_results: 10, include_images: false, time_range: null, include_domains: ["github.com"] };
    render(<ToolCallArgsView tool={tool("tavily__tavily_search", "")} args={args} />);
    expect(screen.getByText("Query")).toBeInTheDocument();
    expect(screen.getByText("mcp gateway")).toBeInTheDocument();
    expect(screen.getByText("Include images")).toBeInTheDocument();
    expect(screen.getByText("No")).toBeInTheDocument();
    expect(screen.getByText("github.com")).toBeInTheDocument();
    expect(screen.queryByText("Time range")).not.toBeInTheDocument();
    expect(screen.queryByText(/"query"/)).not.toBeInTheDocument();
  });

  it("show nothing for a call with no arguments", () => {
    const { container } = render(<ToolCallArgsView tool={tool("get_me", "")} args={{}} />);
    expect(container).toBeEmptyDOMElement();
  });
});

const servers = {
  secretsWindow: false,
  catalogue: [{ id: "github", logo: null, url: "https://api.githubcopilot.com/mcp/" }],
  servers: [
    { id: "github", catalogueId: "github", name: "GitHub", url: "https://api.githubcopilot.com/mcp/", trusted: false,
      tools: [{ name: "search_repositories", readOnly: true, destructive: false }, { name: "create_issue", readOnly: false, destructive: false }] },
    { id: "linear", catalogueId: "linear", name: "Linear", url: "https://mcp.linear.app/mcp", trusted: true,
      tools: [{ name: "create_issue", readOnly: false, destructive: false }, { name: "list_issues", readOnly: true, destructive: false }] },
    { id: "r-acme-crm", catalogueId: null, name: "Acme CRM", url: "https://crm.acme.dev/mcp", trusted: true,
      tools: [{ name: "delete_contact", readOnly: false, destructive: true }] },
  ],
} as unknown as McpServersResponse;

describe("the server behind an MCP tool", () => {
  it("derives the tool prefix as the bridge does", () => {
    expect(toolPrefix("r-acme-crm")).toBe("acme_crm");
    expect(toolPrefix("github")).toBe("github");
  });

  it("matches a bare name, and a prefixed one by its prefix", () => {
    expect(findMcpToolOrigin("search_repositories", servers)).toMatchObject({ serverName: "GitHub", site: "github.com" });
    expect(findMcpToolOrigin("linear__create_issue", servers)).toMatchObject({ serverName: "Linear", site: "linear.app" });
    expect(findMcpToolOrigin("acme_crm__delete_contact", servers)).toMatchObject({
      serverName: "Acme CRM",
      site: "acme.dev",
      tool: "delete_contact",
      destructive: true,
    });
    expect(findMcpToolOrigin("write_file", servers)).toBeNull();
    expect(findMcpToolOrigin("search_repositories", undefined)).toBeNull();
  });

  it("only believes a read-only hint from a trusted server", () => {
    expect(findMcpToolOrigin("search_repositories", servers)?.readOnly).toBe(false);
    expect(findMcpToolOrigin("list_issues", servers)?.readOnly).toBe(true);
  });

  it("puts the server on the approval card: its name, its mark and its tone", () => {
    const originOf = (name: string) => findMcpToolOrigin(name, servers);
    const action = presentApprovalAction({ toolName: "acme_crm__delete_contact", args: { contact_id: "ct_1" } }, originOf);
    expect(action).toMatchObject({
      verb: "Delete contact",
      meta: ["via Acme CRM"],
      tone: "danger",
      server: { name: "Acme CRM", site: "acme.dev" },
    });
    expect(presentApprovalAction({ toolName: "list_issues", args: {} }, originOf).tone).toBe("neutral");
    // Without the list, a bare name is just a tool.
    expect(presentApprovalAction({ toolName: "search_repositories", args: {} }).server).toBeUndefined();
  });

  it("renders the card with the server named", () => {
    render(
      <HitlInputTakeover
        interrupt={{
          interruptId: "i1",
          threadId: "t1",
          content: { value: { action_requests: [{ name: "search_repositories", args: { query: "mcp" } }] } },
        }}
        pendingCount={1}
        onResolve={async () => {}}
        originOf={(name) => findMcpToolOrigin(name, servers)}
      />,
    );
    expect(screen.getByRole("heading", { name: "Search repositories" })).toBeInTheDocument();
    expect(screen.getByText("via GitHub")).toBeInTheDocument();
  });
});
