import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_UI_LANGUAGE,
  UI_LANGUAGE_CODES,
  UI_LANGUAGES,
  uiLanguageInfo,
} from "@/shared/lib/consts";
import { catalogueOf, NAMESPACES } from "@/shared/lib/i18n/catalogues";

/**
 * The language registry (plan 54) and the bridge agree, and catalogue paths
 * map to namespaces by convention (no registration step).
 */
const BRIDGE_SCHEMA = path.resolve(
  process.cwd(),
  "../dialogue_bridge/schema/account/preferences.py",
);

describe("UI language registry", () => {
  it("matches the bridge's UiLanguage literal", () => {
    const source = readFileSync(BRIDGE_SCHEMA, "utf-8");
    const literal = /UiLanguage\s*=\s*Literal\[([^\]]*)\]/.exec(source);
    expect(literal, "UiLanguage = Literal[...] in the bridge schema").not.toBeNull();
    const bridge = [...literal![1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
    expect([...UI_LANGUAGE_CODES].sort()).toEqual(bridge.sort());
  });

  it("lists English first, with a working Intl locale for every language", () => {
    expect(UI_LANGUAGES[0].code).toBe(DEFAULT_UI_LANGUAGE);
    for (const language of UI_LANGUAGES) {
      expect(Intl.DateTimeFormat.supportedLocalesOf([language.intlLocale])).toHaveLength(1);
      expect(["ltr", "rtl"]).toContain(language.dir);
    }
  });

  it("falls back to English for an unknown code", () => {
    expect(uiLanguageInfo("xx").code).toBe("en");
    expect(uiLanguageInfo(null).code).toBe("en");
  });
});

describe("catalogue discovery", () => {
  it.each([
    ["/src/shared/locales/en.json", { ns: "common", lng: "en" }],
    ["/src/app/locales/el.json", { ns: "app", lng: "el" }],
    ["/src/features/chat/locales/el.json", { ns: "chat", lng: "el" }],
    ["/src/features/chat/components/locales/en.json", null],
    ["/src/pages/locales/en.json", null],
  ])("%s", (file, expected) => {
    expect(catalogueOf(file)).toEqual(expected);
  });

  it("finds the Phase 1 namespaces", () => {
    for (const ns of ["common", "chat", "auth", "settings"]) expect(NAMESPACES).toContain(ns);
  });
});
