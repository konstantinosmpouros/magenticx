// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ImageLightbox } from "@/shared/ui/ImageLightbox";

/**
 * The lightbox closes on a click anywhere outside the picture — including the
 * dark bands beside a narrow image, which belong to the full-screen `<img>` box
 * (`object-contain` letterboxes the picture inside it) — and stays open on a
 * click on the picture itself.
 */

/** A 400×800 (portrait) picture drawn in a 1000×800 box: it spans x 300–700. */
function shapeImage(img: HTMLImageElement) {
  Object.defineProperty(img, "naturalWidth", { configurable: true, value: 400 });
  Object.defineProperty(img, "naturalHeight", { configurable: true, value: 800 });
  img.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
}

describe("closing the image preview", () => {
  it("stays open on the picture and closes on the band beside it", () => {
    const onClose = vi.fn();
    render(<ImageLightbox src="data:image/png;base64,AAAA" onClose={onClose} />);
    const img = screen.getByAltText("Full preview") as HTMLImageElement;
    shapeImage(img);

    fireEvent.click(img, { clientX: 500, clientY: 400 });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(img, { clientX: 120, clientY: 400 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
