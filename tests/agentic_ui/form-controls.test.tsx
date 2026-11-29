// @vitest-environment happy-dom
import * as React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ShareConversationDialog from "@/features/sharing/components/SharePanel";
import { SHARE_PICKER_SURFACE } from "@/features/sharing/lib/consts";
import { pickerSurfaceStyle, stepNumber } from "@/shared/lib/utils";
import type { MessageOut } from "@/shared/lib/types";
import { AutocompleteInput } from "@/shared/ui/autocomplete-input";
import { Checkbox } from "@/shared/ui/checkbox";
import { NumberField } from "@/shared/ui/number-field";

/**
 * The shared controls that replace the browser's native checkbox, datalist
 * and number spinner, and the picker surface that lets a picker take its
 * host's palette (shared/ui/checkbox, autocomplete-input, number-field,
 * picker-trigger).
 *
 * Pinned: the Share card's date picker paints with the card's own palette
 * (white selected day on charcoal), not the app tokens; the Checkbox ticks
 * through its wrapping label; the autocomplete offers suggestions yet keeps
 * any typed value (Enter after typing never swaps it for a suggestion); the
 * NumberField's steppers move by `step`, clamp to min / max and still let the
 * value be typed.
 */

describe("picker surface", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 20, 12, 0));
  });
  afterEach(() => vi.useRealTimers());

  it("maps a host palette onto the --picker-* variables", () => {
    expect(pickerSurfaceStyle(undefined)).toBeUndefined();
    expect(pickerSurfaceStyle({ accent: "0 0% 100%", accentFg: "0 0% 4%" })).toEqual({
      "--picker-accent": "0 0% 100%",
      "--picker-accent-fg": "0 0% 4%",
    });
  });

  it("paints the Share card's date picker with the card's palette, the picked day white", () => {
    const message = { id: "m1", sender: "ai", content: "Hi", created_at: new Date(0) } as MessageOut;
    render(
      <ShareConversationDialog
        open
        message={message}
        shareMode="full"
        expiresAt={new Date(2026, 11, 1, 23, 59, 59)}
        onShareModeChange={() => {}}
        onExpiresAtChange={() => {}}
        onClose={() => {}}
        onCreateLink={() => {}}
        onDownloadPdf={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Share expiration date" }));
    // The palette is set on the portalled popover, where the calendar reads it.
    const calendar = document.querySelector<HTMLElement>('[data-slot="calendar"]')!;
    const surface = calendar.closest<HTMLElement>("[data-radix-popper-content-wrapper] > *")!;
    expect(surface.style.getPropertyValue("--picker-bg")).toBe(SHARE_PICKER_SURFACE.bg);
    expect(surface.style.getPropertyValue("--picker-accent")).toBe("0 0% 100%");
    expect(surface.style.getPropertyValue("--picker-accent-fg")).toBe(SHARE_PICKER_SURFACE.accentFg);
    expect(surface).toHaveClass("bg-picker");
    // The picked day fills with that accent: the card's white "Create link" pill.
    const picked = calendar.querySelector<HTMLElement>('[data-day="2026-12-01"] button')!;
    expect(picked).toHaveAttribute("data-selected", "true");
    expect(picked.className).toContain("data-[selected]:bg-picker-accent");
    expect(picked.className).toContain("data-[selected]:text-picker-accent-foreground");
  });
});

describe("Checkbox", () => {
  it("ticks through its wrapping label and reports the new state", () => {
    const onCheckedChange = vi.fn();
    function Row() {
      const [on, setOn] = React.useState(false);
      return (
        <label>
          <Checkbox
            checked={on}
            onCheckedChange={(next) => {
              onCheckedChange(next);
              setOn(next === true);
            }}
          />
          <span>Fetch page</span>
        </label>
      );
    }
    render(<Row />);
    const box = screen.getByRole("checkbox", { name: "Fetch page" });
    expect(box).toHaveAttribute("aria-checked", "false");
    fireEvent.click(screen.getByText("Fetch page"));
    expect(box).toHaveAttribute("aria-checked", "true");
    fireEvent.click(box);
    expect(box).toHaveAttribute("aria-checked", "false");
    expect(onCheckedChange.mock.calls).toEqual([[true], [false]]);
  });

  it("does not toggle when disabled", () => {
    const onCheckedChange = vi.fn();
    render(<Checkbox aria-label="Locked" checked disabled onCheckedChange={onCheckedChange} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Locked" }));
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});

describe("AutocompleteInput", () => {
  function Field({ writes, initial = "" }: { writes: string[]; initial?: string }) {
    const [value, setValue] = React.useState(initial);
    return (
      <AutocompleteInput
        aria-label="Name"
        listLabel="Names"
        value={value}
        onChange={(next) => {
          writes.push(next);
          setValue(next);
        }}
        suggestions={["total", "count", "tone"]}
      />
    );
  }
  const field = () => screen.getByRole("combobox", { name: "Name" });
  const options = () => within(screen.getByRole("listbox", { name: "Names" })).getAllByRole("option");

  it("filters the suggestions as you type and takes one with the arrows and Enter", () => {
    const writes: string[] = [];
    render(<Field writes={writes} />);
    fireEvent.change(field(), { target: { value: "to" } });
    expect(field()).toHaveAttribute("aria-expanded", "true");
    expect(options().map((option) => option.textContent)).toEqual(["total", "tone"]);

    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(field()).toHaveAttribute("aria-activedescendant", options()[0].id);
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(field()).toHaveAttribute("aria-activedescendant", options()[1].id);
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(writes).toEqual(["to", "tone"]);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("keeps a typed value that is not a suggestion, even on Enter", () => {
    const writes: string[] = [];
    render(<Field writes={writes} />);
    fireEvent.change(field(), { target: { value: "t" } });
    expect(options()).toHaveLength(3);
    // Enter without moving to a suggestion keeps the text.
    fireEvent.keyDown(field(), { key: "Enter" });
    fireEvent.change(field(), { target: { value: "tally" } });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(writes).toEqual(["t", "tally"]);
    expect(field()).toHaveValue("tally");
  });

  it("takes a clicked suggestion and closes on Escape", () => {
    const writes: string[] = [];
    render(<Field writes={writes} />);
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(options().map((option) => option.textContent)).toEqual(["total", "count", "tone"]);
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.click(options()[1]);
    expect(writes).toEqual(["count"]);
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("NumberField", () => {
  function Field({ writes, initial, ...rest }: { writes: string[]; initial: string } & Partial<React.ComponentProps<typeof NumberField>>) {
    const [value, setValue] = React.useState(initial);
    return (
      <NumberField
        aria-label="Amount"
        {...rest}
        value={value}
        onChange={(next) => {
          writes.push(next);
          setValue(next);
        }}
      />
    );
  }

  it("steps with the buttons, clamped to min and max, the buttons off at a bound", () => {
    const writes: string[] = [];
    render(<Field writes={writes} initial="2" min={1} max={3} />);
    const less = screen.getByRole("button", { name: "Decrease" });
    const more = screen.getByRole("button", { name: "Increase" });
    fireEvent.click(more);
    expect(screen.getByLabelText("Amount")).toHaveValue(3);
    expect(more).toBeDisabled();
    fireEvent.click(less);
    fireEvent.click(less);
    expect(writes).toEqual(["3", "2", "1"]);
    expect(less).toBeDisabled();
    // Not in the tab order: from the keyboard the arrows step, as the native spinner did.
    expect(less).toHaveAttribute("tabindex", "-1");
  });

  it("still takes typing, and a stepper starts an empty field from min", () => {
    const writes: string[] = [];
    render(<Field writes={writes} initial="" min={5} step={5} />);
    const input = screen.getByLabelText("Amount");
    expect(input).toHaveAttribute("type", "number");
    expect(input).toHaveAttribute("min", "5");
    expect(input).toHaveAttribute("step", "5");
    fireEvent.click(screen.getByRole("button", { name: "Increase" }));
    expect(writes).toEqual(["5"]);
    fireEvent.change(input, { target: { value: "42" } });
    expect(writes).toEqual(["5", "42"]);
    fireEvent.click(screen.getByRole("button", { name: "Increase" }));
    expect(writes).toEqual(["5", "42", "47"]);
  });

  it("steps decimals cleanly and moves by 1 for step any", () => {
    expect(stepNumber("0.1", 1, { step: 0.2 })).toBe(0.3);
    expect(stepNumber("1.5", 1, { step: "any" })).toBe(2.5);
    expect(stepNumber("", -1, {})).toBe(0);
    expect(stepNumber("7", 1, { max: 7 })).toBe(7);
    expect(stepNumber("nope", 1, { min: 2 })).toBe(2);
  });
});
