// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FadingLine } from "@/features/chat/components/message_parts/FadingLine";

/** A title too long for its row fades out at the right edge, on one line; one that fits is left whole. */
const widths = (text: number, room: number) => {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(text);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(room);
};

describe("FadingLine", () => {
  afterEach(() => vi.restoreAllMocks());

  it("fades what does not fit, without wrapping, and keeps the whole text on hover", () => {
    widths(900, 300);
    render(<FadingLine text="Read 9 files, ran 4 commands" />);
    const line = screen.getByTitle("Read 9 files, ran 4 commands");
    expect(line.className).toContain("mask-image");
    expect(line).toHaveClass("whitespace-nowrap");
  });

  it("does not fade a line that fits", () => {
    widths(200, 300);
    render(<FadingLine text="Read 9 files" />);
    expect(screen.getByTitle("Read 9 files").className).not.toContain("mask-image");
  });
});
