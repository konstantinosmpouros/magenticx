import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  BRAND_LOGO_LAYERS,
  BRAND_LOGOS,
  DEFAULT_LOGOS,
  THEME_ATTRIBUTE_VALUES,
  THEME_IDS,
  THEMES,
  brandLogoFor,
  brandLogoLayersFor,
  logoFor,
  markFor,
  orbFor,
  resolveStoredTheme,
  themeFor,
} from "@/styles/theme/themes";

/**
 * The palette themes (src/styles/theme): the registry, the legacy "light" /
 * "dark" names, the pre-render script's copy of the dark ids, and that every
 * theme defines the tokens the components read.
 */
const UI = path.resolve(__dirname, "../../magenticx/agentic_ui");
const read = (rel: string) => readFileSync(path.join(UI, rel), "utf8");
const tokensIn = (css: string) => new Set([...css.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)].map((m) => m[1]));

describe("theme registry", () => {
  it("has the seven palette themes, Daylight first", () => {
    expect(THEMES.map((t) => t.id)).toEqual(["daylight", "obsidian", "carbon", "aurora", "sunset", "sage", "citrus"]);
    expect(THEMES.filter((t) => t.mode === "dark").map((t) => t.id)).toEqual(["obsidian", "carbon"]);
  });

  it("maps legacy names to Daylight and Obsidian, and Midnight to Obsidian", () => {
    expect(themeFor("light").id).toBe("daylight");
    expect(themeFor("dark").id).toBe("obsidian");
    expect(themeFor("midnight").id).toBe("obsidian");
    expect(themeFor(undefined).id).toBe("daylight");
    expect(THEME_ATTRIBUTE_VALUES.dark).toBe("obsidian");
    expect(THEME_ATTRIBUTE_VALUES.midnight).toBe("obsidian");
    expect(THEME_ATTRIBUTE_VALUES.sage).toBe("sage");
    expect(THEME_ATTRIBUTE_VALUES.system).toBeUndefined();
  });

  it("has no System option: a missing or stored system resolves once from the device", () => {
    expect(THEME_IDS).not.toContain("system");
    expect(resolveStoredTheme("system", false)).toBe("daylight");
    expect(resolveStoredTheme("system", true)).toBe("obsidian");
    expect(resolveStoredTheme(null, true)).toBe("obsidian");
    expect(resolveStoredTheme(undefined, false)).toBe("daylight");
    expect(resolveStoredTheme("nonsense", true)).toBe("obsidian");
    // An explicit choice (or a legacy name) wins over the device.
    expect(resolveStoredTheme("sage", true)).toBe("sage");
    expect(resolveStoredTheme("obsidian", false)).toBe("obsidian");
    expect(resolveStoredTheme("midnight", false)).toBe("obsidian");
    expect(resolveStoredTheme("light", true)).toBe("daylight");
    expect(resolveStoredTheme("dark", false)).toBe("obsidian");
  });

  it("theme-init.js migrates the same way before paint", () => {
    const init = read("public/theme-init.js");
    const run = (stored: string | null, prefersDark: boolean) => {
      const store = new Map<string, string>(stored === null ? [] : [["theme", stored]]);
      const attrs: Record<string, string> = {};
      const classes = new Set<string>();
      const window = {
        matchMedia: () => ({ matches: prefersDark }),
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => void store.set(k, v),
        },
      };
      const document = {
        documentElement: {
          setAttribute: (k: string, v: string) => void (attrs[k] = v),
          classList: { toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)) },
          style: {} as Record<string, string>,
        },
      };
      new Function("window", "document", init)(window, document);
      return { stored: store.get("theme"), attr: attrs["data-theme"], dark: classes.has("dark") };
    };
    expect(run("system", true)).toEqual({ stored: "obsidian", attr: "obsidian", dark: true });
    expect(run(null, false)).toEqual({ stored: "daylight", attr: "daylight", dark: false });
    expect(run("dark", false)).toEqual({ stored: "obsidian", attr: "obsidian", dark: true });
    expect(run("midnight", false)).toEqual({ stored: "obsidian", attr: "obsidian", dark: true });
    expect(run("citrus", true)).toEqual({ stored: "citrus", attr: "citrus", dark: false });
    for (const id of THEME_IDS) expect(run(id, false).stored).toBe(id);
  });

  it("gives every theme a logo and an orb", () => {
    // Each theme draws the mAgenticX cubes in its own colours.
    // Obsidian keeps the artwork of Midnight, the theme it replaced; Carbon shares it.
    const art = (id: string) => (id === "obsidian" || id === "carbon" ? "midnight" : id);
    for (const theme of THEMES) {
      expect(logoFor(theme.id)).toBe(`/brand/logos/magenticx/${art(theme.id)}-mark.webp`);
    }
    expect(logoFor("dark")).toBe(logoFor("obsidian"));
    expect(DEFAULT_LOGOS.dark).toBe("/brand/logos/magenticx/midnight-mark.webp");
    expect(orbFor("daylight")).toBe("/brand/logos/fluid-orb/daylight-mark.webp");
    expect(orbFor("dark")).toBe("/brand/logos/fluid-orb/midnight-mark.webp");
    for (const theme of THEMES) {
      expect(orbFor(theme.id)).toBe(`/brand/logos/fluid-orb/${art(theme.id)}-mark.webp`);
      expect(() => readFileSync(path.join(UI, "public", orbFor(theme.id)))).not.toThrow();
    }
  });

  it("draws the mAgenticX logo from the one registry, the theme's own on any background", () => {
    // The glass reads on light and dark alike, so `on` never swaps a theme's own logo.
    expect(brandLogoFor("mark", "sage")).toBe(logoFor("sage"));
    expect(brandLogoFor("mark", "daylight", "dark")).toBe(logoFor("daylight"));
    expect(brandLogoFor("full", "obsidian", "light")).toBe(logoFor("obsidian"));
    // The sidebar's logo and the slot's mark are the same artwork.
    for (const theme of THEMES) expect(brandLogoFor("mark", theme.id)).toBe(logoFor(theme.id));
    // Every path it names — the themes' own and the fallbacks — ships in public/.
    const files = [
      ...THEMES.map((theme) => theme.logo!),
      ...Object.values(BRAND_LOGOS).flatMap((inks) => Object.values(inks)),
    ];
    for (const file of files) {
      expect(() => readFileSync(path.join(UI, "public", file))).not.toThrow();
    }
  });

  it("splits every theme's logo into the layers the animated logo moves, shipped in public/", () => {
    expect(BRAND_LOGO_LAYERS).toEqual(["base", "cube1", "cube2", "cube3"]);
    expect(brandLogoLayersFor("dark")).toEqual(brandLogoLayersFor("obsidian"));
    for (const theme of THEMES) {
      const layers = brandLogoLayersFor(theme.id)!;
      const art = theme.id === "obsidian" || theme.id === "carbon" ? "midnight" : theme.id;
      expect(layers).toEqual(BRAND_LOGO_LAYERS.map((part) => `/brand/logos/magenticx/layers/${art}-${part}.webp`));
      for (const file of layers) expect(() => readFileSync(path.join(UI, "public", file))).not.toThrow();
    }
  });

  it("gives every theme its soft-node mark, shipped in public/", () => {
    expect(markFor("sunset")).toBe("/brand/logos/soft-node/sunset-mark.webp");
    expect(markFor("dark")).toBe("/brand/logos/soft-node/midnight-mark.webp");
    expect(markFor("nope")).toBe("/brand/logos/soft-node/daylight-mark.webp");
    for (const theme of THEMES) {
      const art = theme.id === "obsidian" || theme.id === "carbon" ? "midnight" : theme.id;
      expect(theme.mark).toBe(`/brand/logos/soft-node/${art}-mark.webp`);
      expect(() => readFileSync(path.join(UI, "public", theme.mark!))).not.toThrow();
    }
  });

  it("theme-init.js knows the same dark ids and aliases", () => {
    const init = read("public/theme-init.js");
    const dark = THEMES.filter((t) => t.mode === "dark").map((t) => `"${t.id}"`);
    expect(init).toContain(`DARK_THEMES = [${dark.join(", ")}]`);
    expect(init).toContain(`THEMES = [${THEME_IDS.map((id) => `"${id}"`).join(", ")}]`);
    expect(init).toContain('ALIASES = { light: "daylight", dark: "obsidian", midnight: "obsidian" }');
  });
});

describe("theme stylesheets", () => {
  const light = tokensIn(read("src/styles/theme/light.css"));
  const obsidian = tokensIn(read("src/styles/theme/obsidian.css"));
  const roles = ["--theme-primary", "--theme-primary-fg", "--theme-glow", "--theme-gradient", "--tint", "--tint-line"];
  const orbGlow = ["--orb-glow-1", "--orb-glow-2", "--orb-glow-3"];

  it("every theme has its stylesheet, imported", () => {
    const index = read("src/index.css");
    for (const theme of THEMES) {
      expect(read(`src/styles/theme/${theme.id}.css`)).toContain(`:root[data-theme="${theme.id}"]`);
      expect(index).toContain(`./styles/theme/${theme.id}.css`);
    }
  });

  it("each light theme sets its roles and orb halo", () => {
    for (const theme of THEMES.filter((t) => t.mode === "light")) {
      const own = tokensIn(read(`src/styles/theme/${theme.id}.css`));
      for (const token of [...roles, ...orbGlow]) expect(own, `${theme.id} ${token}`).toContain(token);
    }
  });

  it("Obsidian defines every token the light themes share", () => {
    const inherited = new Set(["--radius", "--transition-smooth", "--transition-slow"]);
    for (const token of light) {
      if (inherited.has(token)) continue;
      expect(obsidian, token).toContain(token);
    }
    for (const token of [...roles.slice(0, 4), ...orbGlow, "--subagent-active", "--subagent-active-glow"]) {
      expect(obsidian, token).toContain(token);
    }
  });

  it("Carbon lifts Obsidian's greys and its frame, and comes after it", () => {
    const index = read("src/index.css");
    expect(index.indexOf("theme/carbon.css")).toBeGreaterThan(index.indexOf("theme/obsidian.css"));
    const carbon = tokensIn(read("src/styles/theme/carbon.css"));
    for (const token of ["--background", "--card", "--muted", "--border", "--app-frame"]) {
      expect(carbon, token).toContain(token);
    }
    expect(light).toContain("--app-frame");
    expect(obsidian).toContain("--app-frame");
  });
});
