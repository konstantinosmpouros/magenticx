// `toBeInTheDocument` and friends. A static import because the module is a
// global type augmentation, which cannot be `await import()`-ed; it only
// registers matchers on `expect`, so it is harmless under the node env too.
import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import type { Resource } from "i18next";

import { i18n, initI18n } from "@/shared/lib/i18n";
import { catalogueOf } from "@/shared/lib/i18n/catalogues";
import { writeStoredLanguage } from "@/shared/lib/i18n/storage";

/**
 * Vitest setup, shared by every JS test in this folder.
 *
 * Runs under BOTH environments: the default `node` (pure-logic tests: reducers,
 * wire transforms, storage) and `happy-dom` (component tests, opted into per
 * file with `// @vitest-environment happy-dom` on line 1). Everything
 * DOM-related is therefore guarded on `window` existing — without the guard the
 * node-environment tests fail at import before a single assertion runs.
 *
 * happy-dom rather than jsdom: jsdom's CSS parser does `require()` of an ES
 * module, which needs Node >= 22, and this repo is developed on Node 20.
 */
const hasDom = typeof window !== "undefined";

if (hasDom) {
  // Not implemented by happy-dom, and the shell touches both on mount.
  // Stubbing centrally keeps the failure legible: a missing browser API is one
  // entry here, not a mystery "not a function" inside an unrelated assertion.
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  }

  if (!window.ResizeObserver) {
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }

  // The Web Animations spec has `cancel()` reject `finished` with an
  // AbortError AND mark that promise handled, so a browser reports nothing.
  // happy-dom (since 20.14) rejects it unhandled, and every animation Framer
  // Motion stops on unmount then surfaces as an "Unhandled Rejection" that
  // fails the run. Mark it handled before cancelling, as a browser does.
  const AnimationClass = window.Animation as typeof Animation | undefined;
  if (AnimationClass?.prototype.cancel) {
    const cancel = AnimationClass.prototype.cancel;
    AnimationClass.prototype.cancel = function (this: Animation) {
      this.finished.catch(() => {});
      cancel.call(this);
    };
  }
}

if (hasDom) {
  // The canvas remembers the mode picked from its menu in localStorage
  // (plan 44, Phase 4.6). A test that picks Viewing must not open the next
  // test's document for reading.
  afterEach(() => {
    try {
      const storage = window.localStorage;
      const keys: string[] = [];
      for (let index = 0; index < storage.length; index += 1) keys.push(storage.key(index) ?? "");
      for (const key of keys) if (key.startsWith("mx_canvas_")) storage.removeItem(key);
    } catch {
      // No storage in this environment: nothing was remembered.
    }
  });
}

/**
 * Translations (plan 54). Every test runs in English with every catalogue
 * bundled up front, so a component renders real strings (never keys) on its
 * first render, synchronously. The app loads the same files lazily instead.
 * A test that switches the language (`i18n.changeLanguage("el")`) is reset to
 * English after it, and any language it stored is forgotten.
 */
const CATALOGUES = import.meta.glob<{ default: Record<string, unknown> }>(
  "/src/**/locales/*.json",
  {
    eager: true,
  },
);
const resources: Resource = {};
for (const [path, module] of Object.entries(CATALOGUES)) {
  const found = catalogueOf(path);
  if (found) (resources[found.lng] ??= {})[found.ns] = module.default;
}
await initI18n({ lng: "en", resources });

afterEach(async () => {
  if (i18n.language !== "en") await i18n.changeLanguage("en");
  writeStoredLanguage(null);
});
