// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import HelpTab from "@/features/settings/components/profile_parts/HelpTab";

/**
 * The Help window: the documentation, and every public legal page. `/docs` is a
 * static site beside the app, so each of them is a real link in a new tab.
 */
it("links to the documentation and to every legal page, in a new tab", () => {
  render(<HelpTab onOpenShortcuts={vi.fn()} />);
  const links = screen.getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/docs",
    "/terms",
    "/privacy",
    "/cookies",
    "/delete-account",
  ]);
  for (const link of links) expect(link.getAttribute("target")).toBe("_blank");
});
