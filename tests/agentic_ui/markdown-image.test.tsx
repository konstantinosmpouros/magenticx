// @vitest-environment happy-dom
/**
 * Images in Markdown: the page only loads its own images (`img-src 'self'
 * data: blob:`), so a remote `![alt](https://…)` in an agent's answer used to
 * show broken, with Streamdown's download button. Signed in, the picture is
 * shown through the bridge (`/api/v1/remote-images/…`); otherwise, or when the
 * bridge has none, it is a link chip. The page never asks the site itself.
 */
import { afterEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { MarkdownImage } from "@/shared/ui/markdown-image";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

const DOCKER = "https://www.docker.com/app/uploads/2025/07/MCP-Gateway-blog-Fig.png";

describe("MarkdownImage", () => {
  it("turns a remote image into a safe link chip, never an <img>", () => {
    const { container } = render(<MarkdownImage src={DOCKER} alt="Gateway diagram" />);
    const chip = screen.getByRole("link", { name: /Gateway diagram/ });
    expect(chip).toHaveAttribute("href", DOCKER);
    expect(chip).toHaveAttribute("target", "_blank");
    expect(chip).toHaveAttribute("rel", "noopener noreferrer nofollow");
    expect(chip).toHaveTextContent("docker.com");
    expect(container.querySelector(`img[src="${DOCKER}"]`)).toBeNull();
  });

  it("renders the images this page may load", () => {
    const { container } = render(
      <>
        <MarkdownImage src="data:image/png;base64,aGk=" alt="inline" />
        <MarkdownImage src="/brand/logo.svg" alt="ours" />
      </>,
    );
    expect(container.querySelectorAll("img")).toHaveLength(2);
  });

  it("never links a script or a protocol-relative URL", () => {
    const { container } = render(
      <>
        <MarkdownImage src="javascript:alert(1)" alt="bad" />
        <MarkdownImage src="//evil.example/x.png" alt="sneaky" />
      </>,
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("bad")).toBeInTheDocument();
  });

  it("is what the Markdown renderer uses for images", () => {
    const { container } = render(<MarkdownRenderer content={`See ![the diagram](${DOCKER}).`} />);
    expect(screen.getByRole("link", { name: /the diagram/ })).toHaveAttribute("href", DOCKER);
    expect(container.querySelector(`img[src="${DOCKER}"]`)).toBeNull();
  });
});

describe("MarkdownImage, signed in", () => {
  afterEach(() => useWorkspaceStore.setState({ isLoggedIn: false, userId: null } as never));

  it("shows the picture through our own origin, with a link to its site", () => {
    useWorkspaceStore.setState({ isLoggedIn: true, userId: "u1", pendingDeletion: false } as never);
    const { container } = render(<MarkdownImage src={DOCKER} alt="Gateway diagram" />);
    const img = container.querySelector("img:not([data-testid=site-icon])") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(`/api/v1/remote-images/u1?url=${encodeURIComponent(DOCKER)}`);
    expect(container.querySelector(`img[src="${DOCKER}"]`)).toBeNull();
    expect(screen.getByRole("link", { name: /docker\.com/ })).toHaveAttribute("href", DOCKER);
    expect(screen.getByRole("button", { name: /Open the image: Gateway diagram/ })).toBeInTheDocument();
  });

  it("falls back to the link chip when the bridge has no image", () => {
    useWorkspaceStore.setState({ isLoggedIn: true, userId: "u1", pendingDeletion: false } as never);
    const { container } = render(<MarkdownImage src={DOCKER} alt="Gateway diagram" />);
    fireEvent.error(container.querySelector("img:not([data-testid=site-icon])") as HTMLImageElement);
    expect(screen.getByRole("link", { name: /Gateway diagram/ })).toHaveAttribute("href", DOCKER);
    expect(screen.queryByRole("button", { name: /Open the image/ })).toBeNull();
  });
});
