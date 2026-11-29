// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import path from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DARK_SCRIM, PANEL_TIMING, SCRIM } from "@/shared/lib/motion/panels";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { ModalLayer } from "@/shared/ui/modal-layer";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/shared/ui/sheet";

/**
 * Sheets and dialogs dim the page with a plain scrim from the theme, never a
 * `backdrop-blur`: blurring a busy page re-filters everything behind it on each
 * frame of the open and close. The scrim fades in 150–200 ms and out in ~65%
 * of that.
 */
const UI = path.resolve(__dirname, "../../magenticx/agentic_ui");
const read = (file: string) => readFileSync(path.join(UI, file), "utf8");

function backdropOf(container: ParentNode = document) {
  const node = container.querySelector<HTMLElement>(".mx-backdrop");
  expect(node).not.toBeNull();
  return node as HTMLElement;
}

describe("overlay scrim", () => {
  it("Sheet's overlay is the scrim, without backdrop-blur", () => {
    render(
      <Sheet open>
        <SheetContent>
          <SheetTitle>Sources</SheetTitle>
          <SheetDescription>Pages the agent read</SheetDescription>
        </SheetContent>
      </Sheet>,
    );
    const overlay = backdropOf();
    expect(overlay.className).not.toMatch(/backdrop-blur/);
    expect(overlay.classList).toContain(SCRIM);
  });

  it("Dialog's overlay is the scrim, without backdrop-blur", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Rename</DialogTitle>
          <DialogDescription>A new name for the chat</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    const overlay = backdropOf();
    expect(overlay.className).not.toMatch(/backdrop-blur/);
    expect(overlay.classList).toContain(SCRIM);
  });

  it("ModalLayer's default backdrop is the scrim, without backdrop-blur", () => {
    const { container } = render(
      <ModalLayer open>
        <p>Card</p>
      </ModalLayer>,
    );
    const backdrop = container.querySelector<HTMLElement>('[aria-hidden="true"]');
    expect(backdrop).not.toBeNull();
    expect(backdrop!.className).not.toMatch(/backdrop-blur/);
    expect(backdrop!.classList).toContain(SCRIM);
    expect(DARK_SCRIM).not.toMatch(/backdrop-blur/);
  });

  it("the shared overlay sources carry no backdrop-blur", () => {
    for (const file of [
      "src/shared/ui/sheet.tsx",
      "src/shared/ui/dialog.tsx",
      "src/shared/ui/modal-layer.tsx",
      "src/shared/ui/premium-modal-shell.tsx",
      "src/shared/ui/confirm-dialog.tsx",
    ]) {
      expect(read(file), file).not.toMatch(/backdrop-blur/);
    }
  });

  it("every theme mode defines the scrim tokens, and Tailwind maps bg-scrim to them", () => {
    for (const file of ["src/styles/theme/light.css", "src/styles/theme/midnight.css"]) {
      const css = read(file);
      expect(css, file).toMatch(/--scrim:\s*[^;]+;/);
      expect(css, file).toMatch(/--scrim-alpha:\s*0?\.\d+;/);
    }
    expect(read("tailwind.config.ts")).toContain("scrim: 'hsl(var(--scrim) / var(--scrim-alpha))'");
  });

  it("fades in 150–200 ms and out in about 65% of that", () => {
    const { enter, exit } = PANEL_TIMING.backdrop;
    expect(enter).toBeGreaterThanOrEqual(0.15);
    expect(enter).toBeLessThanOrEqual(0.2);
    expect(exit / enter).toBeGreaterThanOrEqual(0.6);
    expect(exit / enter).toBeLessThanOrEqual(0.7);
  });
});
