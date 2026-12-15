// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { browserUiLanguage, matchUiLanguage } from "@/shared/lib/i18n/detect";
import { pseudoLocalize } from "@/shared/lib/i18n/pseudo";
import {
  readStoredLanguage,
  subscribeStoredLanguage,
  UI_LANGUAGE_STORAGE_KEY,
  writeStoredLanguage,
} from "@/shared/lib/i18n/storage";
import { initialLanguage } from "@/shared/lib/i18n";

/** Language detection and the device's stored choice (plan 54). */
describe("matchUiLanguage", () => {
  it.each([
    [["el-GR", "en-US"], "el"],
    [["en-GB"], "en"],
    [["ja-JP", "el"], "el"],
    [["EL_cy"], "el"],
    [["ja-JP", "zh"], null],
    [["fr-FR", "el"], "fr"],
    [[], null],
  ])("%j → %s", (tags, expected) => {
    expect(matchUiLanguage(tags)).toBe(expected);
  });

  it("falls back to English when nothing matches", () => {
    expect(browserUiLanguage(["ja-JP"])).toBe("en");
  });
});

describe("stored language", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("reads only shipped codes and the pseudo-locale", () => {
    expect(readStoredLanguage()).toBeNull();
    window.localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, "el");
    expect(readStoredLanguage()).toBe("el");
    window.localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, "en-XA");
    expect(readStoredLanguage()).toBe("en-XA");
    window.localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, "<script>");
    expect(readStoredLanguage()).toBeNull();
  });

  it("writes, clears and tells subscribers", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeStoredLanguage(listener);
    writeStoredLanguage("el");
    expect(window.localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBe("el");
    writeStoredLanguage(null);
    expect(window.localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    writeStoredLanguage("en");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("prefers the stored choice over the browser", () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["el-GR"]);
    expect(initialLanguage()).toBe("el");
    writeStoredLanguage("en");
    expect(initialLanguage()).toBe("en");
  });

  it("survives storage that throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(readStoredLanguage()).toBeNull();
    expect(() => writeStoredLanguage("el")).not.toThrow();
  });
});

describe("pseudoLocalize", () => {
  it("accents text but keeps placeholders and tags", () => {
    const out = pseudoLocalize("Hello {{name}}, <bold>read</bold> this");
    expect(out).toContain("{{name}}");
    expect(out).toContain("<bold>");
    expect(out).toContain("</bold>");
    expect(out).not.toContain("Hello");
    expect(out.startsWith("⟦") && out.endsWith("⟧")).toBe(true);
  });
});
