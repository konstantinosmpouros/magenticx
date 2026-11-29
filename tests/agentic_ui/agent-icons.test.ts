// @vitest-environment happy-dom
import { createElement } from "react";
import { render, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import { AGENT_ICONS, DEFAULT_AGENT_ICON, mapIcon } from "@/shared/lib/consts/icons";
import { loadLucideIcon, toLucideIconName } from "@/shared/lib/lucideIcons";
import { AGENT_TEMPLATES } from "@/features/agents/lib/agentTemplates";
import { ICON_CATALOG } from "@/features/agents/lib/iconCatalog";

/**
 * Agent icons: any Lucide icon by its kebab name, the most used drawn at once
 * and the rest fetched on first draw (plan 45 keeps the full set out of the
 * first download). Agents saved before the full set carry PascalCase names,
 * which must keep drawing the same icon.
 */
describe("agent icon map", () => {
  // Every name an agent could be saved with before the full set: the platform
  // agents' class attributes (omni, HR, orthodox, retail) and the old 12-icon
  // picker, each with the icon it drew then.
  // Lucide names each icon component after the icon (`displayName`); the old
  // `BarChart3` export was already an alias of `ChartColumn`.
  const LEGACY: ReadonlyArray<[string, string]> = [
    ["BrainCircuit", "BrainCircuit"],
    ["Building2", "Building2"],
    ["BookOpen", "BookOpen"],
    ["ShoppingBag", "ShoppingBag"],
    ["Bot", "Bot"],
    ["Telescope", "Telescope"],
    ["Sparkles", "Sparkles"],
    ["Compass", "Compass"],
    ["Scale", "Scale"],
    ["FlaskConical", "FlaskConical"],
    ["Library", "Library"],
    ["PenLine", "PenLine"],
    ["Wrench", "Wrench"],
    ["BarChart3", "ChartColumn"],
    ["Search", "Search"],
  ];

  it.each(LEGACY)("still draws %s at once, as before", (name, drawn) => {
    const Icon = mapIcon(name);
    expect(Object.values(AGENT_ICONS)).toContain(Icon);
    expect(Icon.displayName).toBe(drawn);
  });

  it.each([
    ["brain-circuit", "BrainCircuit"],
    ["building-2", "Building2"],
    ["chart-column", "ChartColumn"],
    ["bot", "Bot"],
  ])("draws the kebab name %s at once", (name, drawn) => {
    const Icon = mapIcon(name);
    expect(Object.values(AGENT_ICONS)).toContain(Icon);
    expect(Icon.displayName).toBe(drawn);
    expect(mapIcon(name)).toBe(AGENT_ICONS[name]);
  });

  it("draws every starter template's icon at once, by its kebab name", () => {
    for (const template of AGENT_TEMPLATES) {
      expect(template.icon).toMatch(/^[a-z0-9-]+$/);
      expect(Object.keys(AGENT_ICONS)).toContain(template.icon);
      expect(Object.keys(AGENT_ICONS)).toContain(template.draft("m").icon);
    }
  });

  it("falls back to Building2 at once for a value that cannot be an icon name", () => {
    expect(DEFAULT_AGENT_ICON.displayName).toBe("Building2");
    for (const value of [
      undefined,
      null,
      "",
      "   ",
      "__proto__",
      "not an icon",
      "x".repeat(65),
      "🤖",
    ]) {
      expect(mapIcon(value)).toBe(DEFAULT_AGENT_ICON);
    }
  });

  it("gives one component per fetched name, so a redraw keeps its type", () => {
    expect(mapIcon("banknote")).toBe(mapIcon("banknote"));
    expect(mapIcon("Banknote")).toBe(mapIcon("banknote"));
  });
});

describe("toLucideIconName", () => {
  it.each([
    ["banknote", "banknote"],
    ["BrainCircuit", "brain-circuit"],
    ["Building2", "building-2"],
    ["BarChart3", "chart-column"],
    ["Move3d", "move-3d"],
    ["  church ", "church"],
  ])("reads %s as %s", (value, name) => {
    expect(toLucideIconName(value)).toBe(name);
  });

  it.each(["", "Not An Icon", "-church", "church-", "a--b", "<svg>", "x".repeat(65)])(
    "rejects %j",
    (value) => {
      expect(toLucideIconName(value)).toBeNull();
    },
  );
});

describe("a fetched icon", () => {
  it("draws the real icon once it is in", async () => {
    const Banknote = mapIcon("banknote");
    const { container } = render(createElement(Banknote, { className: "h-4 w-4" }));
    await waitFor(() => expect(container.querySelector("svg.lucide-banknote")).not.toBeNull());
    expect(container.querySelector("svg")?.getAttribute("class")).toContain("h-4 w-4");
  });

  it("draws the fallback for a well-formed name Lucide does not have", async () => {
    for (const name of ["not-an-icon", "constructor"]) {
      const Unknown = mapIcon(name);
      const { container, unmount } = render(createElement(Unknown, { className: "h-4 w-4" }));
      await waitFor(() => expect(container.querySelector("svg.lucide-building2")).not.toBeNull());
      unmount();
    }
    await expect(loadLucideIcon("hasOwnProperty")).resolves.toBeNull();
  });
});

describe("the icon catalog", () => {
  it("lists exactly the icons lucide-react can load", () => {
    // The loader map lucide-react ships, read as text like the catalog's
    // generator does (scripts/lucide-icon-catalog.mjs).
    const loaderMap = readFileSync(
      path.resolve(
        __dirname,
        "../../magenticx/agentic_ui/node_modules/lucide-react/dynamicIconImports.js",
      ),
      "utf8",
    );
    const loadable = [...loaderMap.matchAll(/^\s*"([a-z0-9-]+)":/gm)].map((match) => match[1]);
    const names = ICON_CATALOG.map(([name]) => name);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual(loadable.sort());
    expect(names.length).toBeGreaterThan(1400);
  });
});
