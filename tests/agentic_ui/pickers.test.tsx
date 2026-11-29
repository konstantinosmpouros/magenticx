// @vitest-environment happy-dom
import * as React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  minuteOptions,
  normalizeTypedTime,
  parseDateValue,
  parseTimeValue,
  splitDateTimeValue,
} from "@/shared/lib/utils";
import { DatePicker } from "@/shared/ui/date-picker";
import { DateTimePicker } from "@/shared/ui/date-time-picker";
import { TimePicker } from "@/shared/ui/time-picker";

/**
 * The shared pickers that replace the browser's native date / time /
 * datetime-local inputs (shared/ui/date-picker, time-picker,
 * date-time-picker).
 *
 * Pinned: each reads and writes the native input's exact string ("YYYY-MM-DD",
 * "HH:MM", "YYYY-MM-DDTHH:MM"), so no payload changes; the time picker's
 * columns, typed field and keyboard; the date picker's `min` blocking the days
 * and months before it; and the date-and-time composition filling a missing
 * half so the value is always whole.
 *
 * "Now" is frozen (Date only; Radix's timers stay real) so `min` and "today"
 * are fixed: Friday 2026-11-20, noon.
 */

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 20, 12, 0));
});

afterEach(() => {
  vi.useRealTimers();
});

/** A picker over a value it owns, recording every write, like a form holds it. */
function Controlled<P extends { value: string; onChange: (value: string) => void }>({
  Picker,
  initial,
  writes,
  ...rest
}: {
  Picker: React.ComponentType<P>;
  initial: string;
  writes: string[];
} & Omit<P, "value" | "onChange">) {
  const [value, setValue] = React.useState(initial);
  const props = {
    ...rest,
    value,
    onChange: (next: string) => {
      writes.push(next);
      setValue(next);
    },
  } as unknown as P;
  return <Picker {...props} />;
}

const panel = () => screen.queryByTestId("time-picker-panel");
const column = (name: "Hour" | "Minute") => screen.getByRole("listbox", { name });
const option = (name: "Hour" | "Minute", text: string) => within(column(name)).getByRole("option", { name: text });

describe("value helpers", () => {
  it("reads dates and times strictly and typed times leniently", () => {
    expect(parseDateValue("2026-12-01")?.getDate()).toBe(1);
    expect(parseDateValue("2026-02-31")).toBeUndefined();
    expect(parseDateValue("")).toBeUndefined();
    expect(parseTimeValue("08:05")).toEqual({ hour: 8, minute: 5 });
    expect(parseTimeValue("24:00")).toBeNull();
    expect(normalizeTypedTime("8:05")).toBe("08:05");
    expect(normalizeTypedTime("0805")).toBe("08:05");
    expect(normalizeTypedTime("805")).toBe("08:05");
    expect(normalizeTypedTime("23.59")).toBe("23:59");
    expect(normalizeTypedTime("24:00")).toBeNull();
    expect(normalizeTypedTime("8:60")).toBeNull();
    expect(normalizeTypedTime("soon")).toBeNull();
  });

  it("steps minutes by five and keeps an off-step current minute", () => {
    expect(minuteOptions(null)).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
    expect(minuteOptions(7)).toEqual([0, 5, 7, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
    expect(minuteOptions(30)).toHaveLength(12);
  });

  it("splits a datetime-local value into its halves", () => {
    expect(splitDateTimeValue("2026-12-01T09:30")).toEqual({ date: "2026-12-01", time: "09:30" });
    expect(splitDateTimeValue("")).toEqual({ date: "", time: "" });
    expect(splitDateTimeValue("nonsense")).toEqual({ date: "", time: "" });
  });
});

describe("TimePicker", () => {
  it("shows the value in 24-hour form, or a placeholder", () => {
    const { rerender } = render(<TimePicker aria-label="At" value="08:00" onChange={() => {}} />);
    expect(screen.getByRole("button", { name: "At" })).toHaveTextContent("08:00");
    rerender(<TimePicker aria-label="At" value="" onChange={() => {}} />);
    expect(screen.getByRole("button", { name: "At" })).toHaveTextContent("--:--");
  });

  it("picks an hour (staying open), then a minute (closing) as HH:MM", () => {
    const writes: string[] = [];
    render(<Controlled Picker={TimePicker} aria-label="At" initial="" writes={writes} />);
    fireEvent.click(screen.getByRole("button", { name: "At" }));
    expect(column("Hour")).toHaveFocus();
    expect(within(column("Hour")).getAllByRole("option")).toHaveLength(24);
    expect(within(column("Minute")).getAllByRole("option")).toHaveLength(12);

    fireEvent.click(option("Hour", "07"));
    expect(writes).toEqual(["07:00"]);
    expect(option("Hour", "07")).toHaveAttribute("aria-selected", "true");
    expect(panel()).not.toBeNull();

    fireEvent.click(option("Minute", "30"));
    expect(writes).toEqual(["07:00", "07:30"]);
    expect(panel()).toBeNull();
    expect(screen.getByRole("button", { name: "At" })).toHaveTextContent("07:30");
  });

  it("keeps an off-step minute in the column, marked as picked", () => {
    render(<TimePicker aria-label="At" value="08:07" onChange={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "At" }));
    expect(option("Minute", "07")).toHaveAttribute("aria-selected", "true");
    expect(option("Hour", "08")).toHaveAttribute("aria-selected", "true");
  });

  it("applies a typed time on Enter and refuses one that is not a time", () => {
    const writes: string[] = [];
    render(<Controlled Picker={TimePicker} aria-label="At" initial="08:00" writes={writes} />);
    fireEvent.click(screen.getByRole("button", { name: "At" }));
    const typed = screen.getByLabelText("Type a time");
    expect(typed).toHaveValue("08:00");

    fireEvent.change(typed, { target: { value: "25:00" } });
    fireEvent.keyDown(typed, { key: "Enter" });
    expect(writes).toEqual([]);
    expect(typed).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Use HH:MM");

    fireEvent.change(typed, { target: { value: "9:45" } });
    fireEvent.keyDown(typed, { key: "Enter" });
    expect(writes).toEqual(["09:45"]);
    expect(panel()).toBeNull();
  });

  it("moves with the arrow keys, picks with Enter and closes with Escape", () => {
    const writes: string[] = [];
    render(<Controlled Picker={TimePicker} aria-label="At" initial="08:00" writes={writes} />);
    fireEvent.click(screen.getByRole("button", { name: "At" }));
    const hours = column("Hour");
    const active = (listbox: HTMLElement) =>
      document.getElementById(listbox.getAttribute("aria-activedescendant") ?? "")?.textContent;
    expect(active(hours)).toBe("08");

    fireEvent.keyDown(hours, { key: "ArrowDown" });
    expect(active(hours)).toBe("09");
    fireEvent.keyDown(hours, { key: "ArrowUp" });
    fireEvent.keyDown(hours, { key: "ArrowUp" });
    expect(active(hours)).toBe("07");
    fireEvent.keyDown(hours, { key: "End" });
    expect(active(hours)).toBe("23");
    fireEvent.keyDown(hours, { key: "Home" });
    expect(active(hours)).toBe("00");
    fireEvent.keyDown(hours, { key: "ArrowDown" });
    fireEvent.keyDown(hours, { key: "ArrowDown" });

    // Enter picks the hour and hands over to the minutes.
    fireEvent.keyDown(hours, { key: "Enter" });
    expect(writes).toEqual(["02:00"]);
    const minutes = column("Minute");
    expect(minutes).toHaveFocus();
    fireEvent.keyDown(minutes, { key: "ArrowDown" });
    fireEvent.keyDown(minutes, { key: "ArrowDown" });
    fireEvent.keyDown(minutes, { key: "Enter" });
    expect(writes).toEqual(["02:00", "02:10"]);
    expect(panel()).toBeNull();

    // ← / → switch columns; Escape closes without writing.
    fireEvent.click(screen.getByRole("button", { name: "At" }));
    fireEvent.keyDown(column("Hour"), { key: "ArrowRight" });
    expect(column("Minute")).toHaveFocus();
    fireEvent.keyDown(column("Minute"), { key: "ArrowLeft" });
    expect(column("Hour")).toHaveFocus();
    fireEvent.keyDown(column("Hour"), { key: "Escape" });
    expect(panel()).toBeNull();
    expect(writes).toHaveLength(2);
  });
});

describe("DatePicker", () => {
  const day = (value: string) => screen.getByRole("dialog").querySelector<HTMLButtonElement>(`[data-day="${value}"] button`);

  it("shows the day in words, or a placeholder", () => {
    const { rerender } = render(<DatePicker aria-label="Date" value="2026-12-01" onChange={() => {}} />);
    expect(screen.getByRole("button", { name: "Date" })).toHaveTextContent("Tue, Dec 1, 2026");
    rerender(<DatePicker aria-label="Date" value="" onChange={() => {}} />);
    expect(screen.getByRole("button", { name: "Date" })).toHaveTextContent("Pick a date");
  });

  it("picks a day as YYYY-MM-DD and closes", () => {
    const writes: string[] = [];
    render(<Controlled Picker={DatePicker} aria-label="Date" initial="2026-12-01" writes={writes} />);
    fireEvent.click(screen.getByRole("button", { name: "Date" }));
    // It opens on the picked day's month, the picked day filled.
    expect(day("2026-12-01")).toHaveAttribute("data-selected", "true");
    fireEvent.click(day("2026-12-15")!);
    expect(writes).toEqual(["2026-12-15"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Date" })).toHaveTextContent("Tue, Dec 15, 2026");
  });

  it("marks today and blocks every day and month before min", () => {
    const writes: string[] = [];
    render(<Controlled Picker={DatePicker} aria-label="Date" initial="" min="2026-11-20" writes={writes} />);
    fireEvent.click(screen.getByRole("button", { name: "Date" }));
    expect(day("2026-11-20")).toHaveAttribute("data-today", "true");
    expect(day("2026-11-19")).toBeDisabled();
    expect(day("2026-11-20")).not.toBeDisabled();
    fireEvent.click(day("2026-11-19")!);
    expect(writes).toEqual([]);
    expect(screen.getByRole("button", { name: /previous month/i })).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(day("2026-11-21")!);
    expect(writes).toEqual(["2026-11-21"]);
  });
});

describe("DateTimePicker", () => {
  it("shows both halves and names them after the field", () => {
    render(<DateTimePicker label="Run at" value="2026-12-01T09:30" onChange={() => {}} />);
    expect(screen.getByRole("button", { name: "Run at, date" })).toHaveTextContent("Tue, Dec 1, 2026");
    expect(screen.getByRole("button", { name: "Run at, time" })).toHaveTextContent("09:30");
  });

  it("writes the whole YYYY-MM-DDTHH:MM value from either half", () => {
    const writes: string[] = [];
    render(<Controlled Picker={DateTimePicker} label="Run at" initial="2026-12-01T09:30" writes={writes} />);
    fireEvent.click(screen.getByRole("button", { name: "Run at, date" }));
    fireEvent.click(screen.getByRole("dialog").querySelector<HTMLButtonElement>('[data-day="2026-12-03"] button')!);
    expect(writes).toEqual(["2026-12-03T09:30"]);

    fireEvent.click(screen.getByRole("button", { name: "Run at, time" }));
    fireEvent.change(screen.getByLabelText("Type a time"), { target: { value: "07:15" } });
    fireEvent.keyDown(screen.getByLabelText("Type a time"), { key: "Enter" });
    expect(writes).toEqual(["2026-12-03T09:30", "2026-12-03T07:15"]);
  });

  it("fills a missing half: the default time, or min's date", () => {
    const writes: string[] = [];
    const { unmount } = render(
      <Controlled Picker={DateTimePicker} label="Run at" initial="" writes={writes} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Run at, date" }));
    fireEvent.click(screen.getByRole("dialog").querySelector<HTMLButtonElement>('[data-day="2026-11-24"] button')!);
    expect(writes).toEqual(["2026-11-24T09:00"]);
    unmount();

    const timed: string[] = [];
    render(<Controlled Picker={DateTimePicker} label="Run at" initial="" min="2026-11-22T10:00" writes={timed} />);
    fireEvent.click(screen.getByRole("button", { name: "Run at, time" }));
    fireEvent.click(option("Hour", "14"));
    expect(timed).toEqual(["2026-11-22T14:00"]);
  });
});
