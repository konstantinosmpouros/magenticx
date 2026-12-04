// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { McpServerTile } from "@/features/plugins/components/mcp_parts/McpServerTile";
import { resetSiteIconFailures } from "@/shared/lib/siteIcons";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/**
 * An MCP server's logo is its vendor site's icon, always from our own origin
 * (the bridge's icon proxy), with the server name's initial when there is no
 * icon, no signed-in user, or the icon fails to load.
 */
beforeEach(() => {
  resetSiteIconFailures();
  useWorkspaceStore.setState({ isLoggedIn: true, userId: "u1", pendingDeletion: null });
});

afterEach(() => {
  useWorkspaceStore.setState({ isLoggedIn: false, userId: null });
});

describe("an MCP server's logo", () => {
  it("is its site's icon, served by our own origin with no referrer", () => {
    render(<McpServerTile host="figma.com" name="Figma" />);
    const logo = screen.getByTestId("mcp-logo");
    expect(logo.getAttribute("src")).toBe("/api/v1/favicons/u1?host=figma.com");
    expect(logo).toHaveAttribute("referrerpolicy", "no-referrer");
  });

  it("falls back to the name's initial when the icon fails, and is not asked again", () => {
    const { unmount } = render(<McpServerTile host="nothing.example.com" name="Nothing" />);
    fireEvent.error(screen.getByTestId("mcp-logo"));
    expect(screen.getByTestId("mcp-logo-fallback").textContent).toBe("N");
    unmount();
    render(<McpServerTile host="nothing.example.com" name="Nothing" />);
    expect(screen.queryByTestId("mcp-logo")).toBeNull();
  });

  it("shows the initial without a host or a signed-in user", () => {
    render(<McpServerTile host={null} name="weather" />);
    expect(screen.getByTestId("mcp-logo-fallback").textContent).toBe("W");
    useWorkspaceStore.setState({ isLoggedIn: false, userId: null });
    render(<McpServerTile host="figma.com" name="Figma" />);
    expect(screen.queryByTestId("mcp-logo")).toBeNull();
  });
});
