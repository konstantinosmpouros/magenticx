// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import SkillBuilder from "@/features/plugins/components/skills_parts/SkillBuilder";
import { TooltipProvider } from "@/shared/ui/tooltip";

/**
 * The skill builder's FILES tree on a touch screen. Its delete buttons used to
 * be `opacity-0` until the row was hovered, and a phone has no hover, so a
 * folder such as `scripts/` could not be deleted there.
 *
 * Pinned here, as a class contract (happy-dom evaluates no media queries):
 * - every hiding class on a delete button is scoped to `[@media(hover:hover)]`,
 *   so a touch screen always shows it, while a mouse still gets the hover reveal;
 * - nothing turns its pointer events off;
 * - it grows to a 44px target on a coarse pointer.
 */

const HOVER_ONLY = "[@media(hover:hover)]:";

function renderBuilder() {
  render(
    <TooltipProvider>
      <SkillBuilder
        mySkills={[]}
        onCreate={vi.fn(async () => null)}
        onClose={vi.fn()}
        prefersReducedMotion
      />
    </TooltipProvider>,
  );
}

function addPath(path: string) {
  fireEvent.change(screen.getByLabelText("New file or folder path"), { target: { value: path } });
  fireEvent.click(screen.getByRole("button", { name: "Add file or folder" }));
}

/** The class tokens that hide the button or turn its pointer events off, unscoped. */
function unscopedHiding(button: HTMLElement): string[] {
  return button.className
    .split(/\s+/)
    .filter((token) => /(^|:)(opacity-0|invisible|hidden|pointer-events-none)$/.test(token))
    .filter((token) => !token.startsWith(HOVER_ONLY));
}

function expectTouchVisible(button: HTMLElement) {
  expect(unscopedHiding(button)).toEqual([]);
  expect(button.className).not.toMatch(/pointer-events-none/);
  // The mouse keeps its hover reveal.
  expect(button.className).toContain(`${HOVER_ONLY}opacity-0`);
  expect(button.className).toContain(`${HOVER_ONLY}group-hover/row:opacity-100`);
  expect(button.className).toContain("[@media(pointer:coarse)]:size-11");
}

describe("the skill builder's file tree on a touch screen", () => {
  afterEach(cleanup);

  it("shows the delete button on a folder without hover", () => {
    renderBuilder();
    addPath("scripts/");

    const remove = screen.getByRole("button", { name: /^Delete folder scripts\/? and its contents$/ });
    expectTouchVisible(remove);
  });

  it("shows the delete button on a file without hover, and still deletes it", async () => {
    renderBuilder();
    addPath("references/api.md");

    const remove = screen.getByRole("button", { name: "Delete references/api.md" });
    expectTouchVisible(remove);

    fireEvent.click(remove);
    // The row fades out (AnimatePresence) before it leaves the DOM.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Delete references/api.md" })).toBeNull(),
    );
  });

  it("offers no delete on the entry file", () => {
    renderBuilder();
    expect(screen.queryByRole("button", { name: "Delete SKILL.md" })).toBeNull();
  });
});
