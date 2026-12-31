// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const updateScheduledTask = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  updateScheduledTask,
}));

import { formatRunDay, timingFromInitial } from "@/features/automations/lib/timing";
import { browserTimezone, toLocalInput } from "@/shared/lib/schedule";
import type { Agent, ScheduledTask } from "@/shared/lib/types";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { AutomationsPageInShell } from "./scheduleFixture";

/**
 * The schedule panel's Timing step (the simple Repeats choice) and its frame.
 *
 * Pinned: every simple mode sends the payload the old form sent for the same
 * schedule (interval seconds, the cron strings `M H * * *`, `M H * * 1-5`,
 * `M H * * d,d`, `M H D * *`, a one-off's runAt); an existing preset cron
 * opens in its simple mode and a non-preset one straight in cron mode, and
 * both save unchanged; the summary says the schedule in words with its next
 * three runs; the panel is a centred dialog on desktop and a bottom sheet on
 * a phone.
 */

const Bot = () => <svg aria-hidden />;
const agents = [{ id: "a1", name: "Research Analyst", icon: Bot, isActive: true }] as unknown as Agent[];

const task = (over: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id: "t1",
  agentId: "a1",
  agentName: "Research Analyst",
  title: "Morning briefing",
  prompt: "Brief me",
  targetMode: "bound",
  notify: false,
  approvalMode: "ask_selected",
  scheduleKind: "cron",
  scheduleSpec: { cron_expr: "0 9 * * 1-5" },
  timezone: "UTC",
  status: "active",
  nextRunAt: new Date(Date.now() + 3600e3),
  lastRunAt: null,
  runCount: 0,
  createdAt: new Date(),
  updatedAt: new Date(),
  isUnread: false,
  isWaiting: false,
  usedAt: new Date(),
  nested: [],
  ...over,
});

function renderPage(items: ScheduledTask[] = []) {
  const onCreate = vi.fn(async () => task({ id: "new" }));
  updateScheduledTask.mockReset().mockResolvedValue(task());
  render(
    <SidebarProvider>
      <AutomationsPageInShell
        items={items.map((t) => ({ kind: "schedule" as const, task: t }))}
        loading={false}
        error={null}
        agents={agents}
        onCreate={onCreate}
        onDelete={vi.fn(async () => {})}
        onOpenResult={vi.fn()}
      />
    </SidebarProvider>,
  );
  return { onCreate };
}

/** Open New schedule with the instruction and an approval mode filled in. */
async function openNew() {
  const h = renderPage();
  fireEvent.click(screen.getByRole("button", { name: /New schedule/ }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Instruction"), { target: { value: "Go" } });
  fireEvent.click(within(dialog).getByRole("radio", { name: "Autopilot" }));
  return { ...h, dialog };
}

/** Open the time picker labelled `label` and type `time` into it (it applies on Enter). */
function typeTime(dialog: HTMLElement, label: string, time: string) {
  fireEvent.click(within(dialog).getByLabelText(label));
  const typed = screen.getByLabelText("Type a time");
  fireEvent.change(typed, { target: { value: time } });
  fireEvent.keyDown(typed, { key: "Enter" });
}

/** Open the date picker labelled `label` and pick `day` ("YYYY-MM-DD") in its calendar. */
function pickDay(dialog: HTMLElement, label: string, day: string) {
  fireEvent.click(within(dialog).getByLabelText(label));
  const cell = document.querySelector<HTMLButtonElement>(`[data-day="${day}"] button`);
  if (!cell) throw new Error(`no ${day} in the open calendar`);
  fireEvent.click(cell);
}

const repeats = (dialog: HTMLElement, name: string) =>
  fireEvent.click(within(within(dialog).getByRole("radiogroup", { name: "Repeats" })).getByRole("radio", { name }));

const base = {
  agentId: "a1",
  prompt: "Go",
  title: undefined,
  targetMode: "fresh",
  approvalMode: "autopilot",
  notify: true,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Timing: each simple mode sends the payload it always did", () => {
  it("Every… sends the interval", async () => {
    const { dialog, onCreate } = await openNew();
    expect(within(dialog).getByRole("radio", { name: "Every…" })).toHaveAttribute("aria-checked", "true");
    // No cron by default.
    expect(within(dialog).queryByLabelText("Cron expression")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Create schedule" }));
    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith({ ...base, scheduleKind: "interval", intervalSeconds: 21600 }),
    );
  });

  it.each<[string, (dialog: HTMLElement) => void, string]>([
    ["Daily", (d) => typeTime(d, "At", "07:30"), "30 7 * * *"],
    ["Weekdays", () => {}, "0 8 * * 1-5"],
    ["Weekly", (d) => fireEvent.click(within(d).getByRole("button", { name: "Wednesday" })), "0 8 * * 1,3"],
    [
      "Monthly",
      (d) => fireEvent.change(within(d).getByLabelText("Day of the month"), { target: { value: "15" } }),
      "0 8 15 * *",
    ],
  ])("%s writes its cron expression", async (mode, set, cron) => {
    const { dialog, onCreate } = await openNew();
    repeats(dialog, mode);
    set(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Create schedule" }));
    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith({
        ...base,
        scheduleKind: "cron",
        cronExpr: cron,
        timezone: browserTimezone(),
      }),
    );
  });

  it("Weekly keeps at least one day", async () => {
    const { dialog } = await openNew();
    repeats(dialog, "Weekly");
    const monday = within(dialog).getByRole("button", { name: "Monday" });
    expect(monday).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(monday);
    expect(monday).toHaveAttribute("aria-pressed", "true");
  });

  it("Once sends the moment as runAt", async () => {
    // "Now" fixed mid-month (Date only), so the day three ahead is in the month the calendar opens on.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 10, 12, 0));
    try {
      const { dialog, onCreate } = await openNew();
      repeats(dialog, "Once");
      const day = toLocalInput(new Date(Date.now() + 3 * 86400e3)).slice(0, 10);
      pickDay(dialog, "Date", day);
      expect(within(dialog).getByLabelText("Date")).toHaveTextContent("Fri, Nov 13, 2026");
      typeTime(dialog, "Time", "10:15");
      expect(within(dialog).getByLabelText("Time")).toHaveTextContent("10:15");
      fireEvent.click(within(dialog).getByRole("button", { name: "Create schedule" }));
      await waitFor(() =>
        expect(onCreate).toHaveBeenCalledWith({
          ...base,
          scheduleKind: "one_off",
          runAt: new Date(`${day}T10:15`).toISOString(),
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("Once blocks the days before today", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 10, 12, 0));
    try {
      const { dialog } = await openNew();
      repeats(dialog, "Once");
      fireEvent.click(within(dialog).getByLabelText("Date"));
      expect(document.querySelector('[data-day="2026-11-09"] button')).toBeDisabled();
      expect(document.querySelector('[data-day="2026-11-10"] button')).not.toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cron sits behind a link, and Back to simple returns to the mode that writes it", async () => {
    const { dialog, onCreate } = await openNew();
    repeats(dialog, "Weekdays");
    fireEvent.click(within(dialog).getByRole("button", { name: "Use a cron expression" }));
    const field = within(dialog).getByLabelText("Cron expression");
    expect(field).toHaveValue("0 8 * * 1-5");
    expect(field).toHaveAttribute("placeholder", "0 8 * * 1-5");
    expect(within(dialog).queryByText(/Five fields/)).toBeNull();
    fireEvent.change(field, { target: { value: "0 9 * * *" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Back to simple" }));
    expect(within(dialog).getByRole("radio", { name: "Daily" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(dialog).getByRole("button", { name: "Use a cron expression" }));
    fireEvent.change(within(dialog).getByLabelText("Cron expression"), { target: { value: "" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create schedule" }));
    expect(await within(dialog).findByText("Enter a cron expression.")).toBeInTheDocument();
    expect(onCreate).not.toHaveBeenCalled();
  });
});

describe("Timing: an existing schedule round-trips", () => {
  const saved = (cron: string) => ({
    agentId: "a1",
    prompt: "Brief me",
    title: "Morning briefing",
    targetMode: "bound",
    approvalMode: "ask_selected",
    notify: false,
    scheduleKind: "cron",
    cronExpr: cron,
    timezone: "UTC",
  });

  it("a preset cron opens in its simple mode and saves unchanged", async () => {
    renderPage([task()]);
    fireEvent.click(screen.getByRole("button", { name: "Morning briefing" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("radio", { name: "Weekdays" })).toHaveAttribute("aria-checked", "true");
    expect(within(dialog).getByLabelText("At")).toHaveTextContent("09:00");
    expect(within(dialog).getByText("Times in UTC")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateScheduledTask).toHaveBeenCalledWith("u1", "t1", saved("0 9 * * 1-5")));
  });

  it("a non-preset cron opens straight in cron mode and saves unchanged", async () => {
    renderPage([task({ scheduleSpec: { cron_expr: "0 9-17 * * *" } })]);
    fireEvent.click(screen.getByRole("button", { name: "Morning briefing" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Cron expression")).toHaveValue("0 9-17 * * *");
    expect(within(dialog).getByRole("button", { name: "Back to simple" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateScheduledTask).toHaveBeenCalledWith("u1", "t1", saved("0 9-17 * * *")));
  });

  it("reads where each stored schedule opens", () => {
    expect(timingFromInitial({ scheduleKind: "cron", scheduleSpec: { cron_expr: "0 9 1 * *" } })).toMatchObject({
      repeat: "monthly",
      cronMode: false,
    });
    expect(timingFromInitial({ scheduleKind: "cron", scheduleSpec: { cron_expr: "0 9 * * MON" } })).toMatchObject({
      cronMode: true,
      cronExpr: "0 9 * * MON",
    });
    expect(timingFromInitial({ scheduleKind: "interval", scheduleSpec: { interval_seconds: 900 } }).repeat).toBe("every");
    expect(timingFromInitial({ scheduleKind: "one_off", scheduleSpec: {} }).repeat).toBe("once");
  });
});

describe("Timing: the summary line", () => {
  it("says the schedule in words, then the next three runs", async () => {
    const { dialog } = await openNew();
    const summary = () => within(dialog).getByTestId("schedule-summary");
    expect(summary()).toHaveTextContent("Every 6 hours");
    expect(summary().textContent).toMatch(/Next: .+ · .+ · .+/);
    repeats(dialog, "Weekdays");
    expect(summary()).toHaveTextContent("Every weekday at 08:00");
    expect(summary().textContent?.split("·")).toHaveLength(3);
  });

  it("words a run by its weekday in the coming week", () => {
    const now = new Date(2026, 10, 30, 7, 0); // a Monday
    expect(formatRunDay(new Date(2026, 10, 30, 8, 0), now)).toBe("Mon 08:00");
    expect(formatRunDay(new Date(2026, 11, 2, 8, 0), now)).toBe("Wed 08:00");
    expect(formatRunDay(new Date(2026, 11, 20, 8, 0), now)).not.toMatch(/^Sun /);
  });
});

describe("the schedule panel's frame", () => {
  it("is a centred dialog on desktop", async () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /New schedule/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAttribute("data-schedule-panel", "dialog");
  });

  it("is a bottom sheet on a phone", async () => {
    // A phone-width screen: the "max-width" query (useIsMobile) matches, hover does not.
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query.includes("max-width"),
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        }) as MediaQueryList,
    );
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /New schedule/ }));
    const dialog = await screen.findByRole("dialog");
    // The panel pattern's BottomSheet (plan 50 R1): the form inside, under a drag handle.
    expect(dialog.querySelector('[data-schedule-panel="sheet"]')).not.toBeNull();
    expect(dialog.querySelector("[data-sheet-handle]")).not.toBeNull();
  });
});
