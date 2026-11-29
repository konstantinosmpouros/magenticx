// @vitest-environment happy-dom
import { useState } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IconPicker } from "@/features/agents/components/builder/inspector/IconPicker";
import { ICON_CATALOG } from "@/features/agents/lib/iconCatalog";
import { ICON_GROUPS, iconLabel, searchIcons } from "@/features/agents/lib/iconSearch";
import {
  MAX_RECENT_ICONS,
  RECENT_ICONS_KEY,
  readRecentIcons,
  withRecentIcon,
  writeRecentIcons,
} from "@/features/agents/lib/recentIcons";

/**
 * The agent builder's icon picker: every Lucide icon, searchable by name and
 * by Lucide's tags, filtered by group, with the last picks in a Recent row.
 */

describe("searchIcons", () => {
  it("lists the whole catalog for no query and no group", () => {
    expect(searchIcons(ICON_CATALOG, "", null)).toHaveLength(ICON_CATALOG.length);
  });

  it("finds icons by their tags, not only their names", () => {
    expect(searchIcons(ICON_CATALOG, "money", null)).toContain("banknote");
    expect(searchIcons(ICON_CATALOG, "school", null)).toContain("graduation-cap");
  });

  it("finds a renamed icon by its old name", () => {
    expect(searchIcons(ICON_CATALOG, "bar chart 3", null)).toContain("chart-column");
  });

  it("needs every word of the query to match", () => {
    const both = searchIcons(ICON_CATALOG, "book open", null);
    expect(both).toContain("book-open");
    expect(both).not.toContain("book-x");
  });

  it("puts the exact name first, then names that start with it", () => {
    const results = searchIcons(ICON_CATALOG, "church", null);
    expect(results[0]).toBe("church");
    const bot = searchIcons(ICON_CATALOG, "bot", null);
    expect(bot[0]).toBe("bot");
    const firstOther = bot.findIndex((name) => !name.startsWith("bot"));
    expect(firstOther).toBeGreaterThan(1);
    expect(bot.slice(firstOther).some((name) => name.startsWith("bot"))).toBe(false);
  });

  it("filters by group, alone and with a query", () => {
    const faith = searchIcons(ICON_CATALOG, "", "faith");
    expect(faith).toContain("church");
    expect(faith).not.toContain("cpu");
    expect(searchIcons(ICON_CATALOG, "", "tech")).toContain("cpu");
    expect(searchIcons(ICON_CATALOG, "money", "commerce")).toContain("banknote");
    expect(searchIcons(ICON_CATALOG, "money", "faith")).not.toContain("banknote");
  });

  it("gives every group some icons", () => {
    for (const group of ICON_GROUPS) {
      expect(searchIcons(ICON_CATALOG, "", group.id).length, group.id).toBeGreaterThan(10);
    }
  });

  it("matches nothing for gibberish", () => {
    expect(searchIcons(ICON_CATALOG, "zzqxv", null)).toEqual([]);
  });
});

describe("recent icons", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("puts the newest first, once, and keeps at most eight", () => {
    let recent: string[] = [];
    for (const name of ["a", "b", "c", "b"]) recent = withRecentIcon(recent, name);
    expect(recent).toEqual(["b", "c", "a"]);
    for (let i = 0; i < 20; i++) recent = withRecentIcon(recent, `icon-${i}`);
    expect(recent).toHaveLength(MAX_RECENT_ICONS);
    expect(recent[0]).toBe("icon-19");
  });

  it("reads back what was written, and ignores what is not a list of names", () => {
    writeRecentIcons(["banknote", "church"]);
    expect(readRecentIcons()).toEqual(["banknote", "church"]);
    window.localStorage.setItem(RECENT_ICONS_KEY, "{not json");
    expect(readRecentIcons()).toEqual([]);
    window.localStorage.setItem(RECENT_ICONS_KEY, JSON.stringify({ a: 1 }));
    expect(readRecentIcons()).toEqual([]);
    window.localStorage.setItem(
      RECENT_ICONS_KEY,
      JSON.stringify(["BrainCircuit", 3, "<b>", "church"]),
    );
    expect(readRecentIcons()).toEqual(["brain-circuit", "church"]);
  });

  it("gets by without storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readRecentIcons()).toEqual([]);
    expect(() => writeRecentIcons(["church"])).not.toThrow();
  });
});

function Harness({ initial, onChange }: { initial: string; onChange: (name: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <IconPicker
      id="agent-icon"
      value={value}
      onChange={(name) => {
        setValue(name);
        onChange(name);
      }}
    />
  );
}

async function openPicker(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /icon|brain circuit|banknote/i }));
  return screen.findByRole("grid", {}, { timeout: 5000 });
}

const cellNames = (grid: HTMLElement) =>
  within(grid)
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));

describe("IconPicker", () => {
  beforeEach(() => window.localStorage.clear());

  it("shows the stored icon, an older PascalCase name included", () => {
    render(<Harness initial="BrainCircuit" onChange={() => {}} />);
    expect(screen.getByRole("button")).toHaveTextContent("Brain circuit");
  });

  it("highlights the current icon in the grid", async () => {
    const user = userEvent.setup();
    render(<Harness initial="BrainCircuit" onChange={() => {}} />);
    const grid = await openPicker(user);
    const current = within(grid).getByRole("button", { name: "Brain circuit" });
    expect(current.closest('[role="gridcell"]')).toHaveAttribute("aria-selected", "true");
    // The current icon holds the grid's one tab stop.
    expect(current).toHaveAttribute("tabindex", "0");
  });

  it("filters the grid as you type, by tag as well as by name", async () => {
    const user = userEvent.setup();
    render(<Harness initial="bot" onChange={() => {}} />);
    const grid = await openPicker(user);
    expect(cellNames(grid)).toContain("Bot");
    await user.type(screen.getByLabelText("Search icons"), "money");
    const expected = searchIcons(ICON_CATALOG, "money", null).map(iconLabel);
    await waitFor(() => expect(cellNames(screen.getByRole("grid"))).not.toContain("Bot"));
    const shown = cellNames(screen.getByRole("grid"));
    expect(shown).toEqual(expected.slice(0, shown.length));
    expect(shown).toContain("Banknote");
    expect(screen.getByText(`${expected.length} icons`)).toBeInTheDocument();
  });

  it("says so when nothing matches, and can show everything again", async () => {
    const user = userEvent.setup();
    render(<Harness initial="bot" onChange={() => {}} />);
    await openPicker(user);
    await user.type(screen.getByLabelText("Search icons"), "zzqxv");
    expect(screen.getByText(/No icons match/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all icons" }));
    expect(await screen.findByRole("grid")).toBeInTheDocument();
  });

  it("narrows the grid to a group", async () => {
    const user = userEvent.setup();
    render(<Harness initial="bot" onChange={() => {}} />);
    await openPicker(user);
    const chip = screen.getByRole("button", { name: "Faith & culture" });
    await user.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "true");
    const faith = searchIcons(ICON_CATALOG, "", "faith").map(iconLabel);
    for (const name of cellNames(screen.getByRole("grid"))) expect(faith).toContain(name);
  });

  it("sets the kebab name on a pick and closes", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial="BrainCircuit" onChange={onChange} />);
    await openPicker(user);
    await user.type(screen.getByLabelText("Search icons"), "banknote");
    await user.click(within(screen.getByRole("grid")).getByRole("button", { name: "Banknote" }));
    expect(onChange).toHaveBeenCalledWith("banknote");
    await waitFor(() => expect(screen.queryByRole("grid")).not.toBeInTheDocument());
    expect(screen.getByRole("button")).toHaveTextContent("Banknote");
  });

  it("picks the best match on Enter in the search field", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial="bot" onChange={onChange} />);
    await openPicker(user);
    await user.type(screen.getByLabelText("Search icons"), "church{Enter}");
    expect(onChange).toHaveBeenCalledWith("church");
  });

  it("remembers picks in a Recent row, newest first", async () => {
    const user = userEvent.setup();
    render(<Harness initial="bot" onChange={() => {}} />);
    for (const name of ["church", "banknote"]) {
      await openPicker(user);
      await user.type(screen.getByLabelText("Search icons"), `${name}{Enter}`);
      await waitFor(() => expect(screen.queryByRole("grid")).not.toBeInTheDocument());
    }
    await openPicker(user);
    const recent = screen.getByRole("group", { name: "Recent icons" });
    expect(
      within(recent)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Banknote", "Church"]);
    expect(within(recent).getByRole("button", { name: "Banknote" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(JSON.parse(window.localStorage.getItem(RECENT_ICONS_KEY) ?? "[]")).toEqual([
      "banknote",
      "church",
    ]);
    // A search hides the row: it is about browsing.
    await user.type(screen.getByLabelText("Search icons"), "a");
    expect(screen.queryByRole("group", { name: "Recent icons" })).not.toBeInTheDocument();
  });

  it("moves through the grid with the arrow keys", async () => {
    const user = userEvent.setup();
    render(<Harness initial="bot" onChange={() => {}} />);
    await openPicker(user);
    await user.type(screen.getByLabelText("Search icons"), "arrow");
    const results = searchIcons(ICON_CATALOG, "arrow", null).map(iconLabel);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toHaveAttribute("aria-label", results[0]);
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toHaveAttribute("aria-label", results[1]);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toHaveAttribute("aria-label", results[1 + 8]);
    await user.keyboard("{Home}");
    expect(document.activeElement).toHaveAttribute("aria-label", results[8]);
    await user.keyboard("{ArrowUp}{ArrowUp}");
    // Up from the first row returns to the search field.
    expect(document.activeElement).toBe(screen.getByLabelText("Search icons"));
  });
});
