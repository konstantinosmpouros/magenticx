import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { DEFAULT_UI_LANGUAGE, UI_LANGUAGE_CODES } from "@/shared/lib/consts";
import { catalogueOf } from "@/shared/lib/i18n/catalogues";

/**
 * Catalogue parity (plan 54): every language says the same things as English.
 *
 * For each namespace and each shipped language: the same keys (plural forms
 * checked against the language's own plural categories), the same
 * `{{placeholders}}` and `<tags>`, arrays where English has arrays, and no
 * empty strings. A missing translation falls back to English at runtime, so
 * without this test it would ship silently.
 */
type Catalogue = Record<string, unknown>;

const FILES = import.meta.glob<{ default: Catalogue }>("/src/**/locales/*.json", { eager: true });

const BY_NAMESPACE = new Map<string, Map<string, Catalogue>>();
const STRAY: string[] = [];
for (const [file, module] of Object.entries(FILES)) {
  const found = catalogueOf(file);
  if (!found) {
    STRAY.push(file);
    continue;
  }
  if (!BY_NAMESPACE.has(found.ns)) BY_NAMESPACE.set(found.ns, new Map());
  BY_NAMESPACE.get(found.ns)!.set(found.lng, module.default);
}

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

/** Every leaf as `a.b.c` → value (strings and string arrays). */
function flatten(catalogue: Catalogue, prefix = ""): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [key, value] of Object.entries(catalogue)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [inner, leaf] of flatten(value as Catalogue, full)) out.set(inner, leaf);
    } else out.set(full, value);
  }
  return out;
}

/** Keys with their plural suffix removed: `cap_one`, `cap_other` → `cap`. */
function baseKeys(flat: Map<string, unknown>): Set<string> {
  return new Set([...flat.keys()].map((key) => key.replace(PLURAL_SUFFIX, "")));
}

const tokens = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((m) => m[0]).sort();
const placeholders = (text: string) => tokens(text, /\{\{\s*[\w.]+\s*(?:,[^}]*)?\}\}/g);
const tags = (text: string) => tokens(text, /<\/?[A-Za-z0-9]+\s*\/?>/g);

/** English's version of a key: the key itself, or its `_other` form for a plural. */
function englishFor(english: Map<string, unknown>, key: string): unknown {
  return english.get(key) ?? english.get(`${key.replace(PLURAL_SUFFIX, "")}_other`);
}

describe("i18n catalogues", () => {
  it("every catalogue file follows the folder convention", () => {
    expect(STRAY).toEqual([]);
  });

  it("every namespace has an English catalogue and a typed i18next.d.ts beside it", () => {
    for (const [ns, languages] of BY_NAMESPACE) {
      expect(languages.has(DEFAULT_UI_LANGUAGE), `${ns} has no en.json`).toBe(true);
    }
    for (const file of Object.keys(FILES)) {
      const typings = path.join(process.cwd(), path.dirname(file), "i18next.d.ts");
      expect(existsSync(typings), `${path.dirname(file)} has no i18next.d.ts`).toBe(true);
    }
  });

  it("only shipped languages have catalogues", () => {
    for (const [ns, languages] of BY_NAMESPACE) {
      for (const lng of languages.keys()) {
        expect(UI_LANGUAGE_CODES, `${ns}/${lng}.json`).toContain(lng);
      }
    }
  });

  for (const [ns, languages] of BY_NAMESPACE) {
    const english = flatten(languages.get(DEFAULT_UI_LANGUAGE) ?? {});
    for (const [lng, catalogue] of languages) {
      if (lng === DEFAULT_UI_LANGUAGE) continue;
      const translated = flatten(catalogue);

      it(`${ns}/${lng} has exactly English's keys`, () => {
        expect([...baseKeys(translated)].sort()).toEqual([...baseKeys(english)].sort());
      });

      it(`${ns}/${lng} has every plural form ${lng} needs`, () => {
        const categories = new Intl.PluralRules(lng).resolvedOptions().pluralCategories;
        const plurals = new Set(
          [...english.keys()]
            .filter((key) => PLURAL_SUFFIX.test(key))
            .map((key) => key.replace(PLURAL_SUFFIX, "")),
        );
        for (const base of plurals) {
          for (const category of categories) {
            expect(
              translated.has(`${base}_${category}`),
              `${ns}:${base}_${category} (${lng})`,
            ).toBe(true);
          }
        }
      });

      it(`${ns}/${lng} keeps English's placeholders, tags and shapes`, () => {
        for (const [key, value] of translated) {
          const source = englishFor(english, key);
          if (Array.isArray(source)) {
            expect(Array.isArray(value), `${ns}:${key} must be an array`).toBe(true);
            const sourceHoles = new Set(source.flatMap((item) => placeholders(String(item))));
            for (const item of value as unknown[]) {
              for (const hole of placeholders(String(item))) {
                expect(sourceHoles.has(hole), `${ns}:${key} has unknown ${hole}`).toBe(true);
              }
            }
            continue;
          }
          expect(typeof value, `${ns}:${key}`).toBe("string");
          expect(placeholders(value as string), `${ns}:${key} placeholders`).toEqual(
            placeholders(String(source)),
          );
          expect(tags(value as string), `${ns}:${key} tags`).toEqual(tags(String(source)));
        }
      });
    }
  }

  it("no catalogue has an empty string", () => {
    for (const [ns, languages] of BY_NAMESPACE) {
      for (const [lng, catalogue] of languages) {
        for (const [key, value] of flatten(catalogue)) {
          const values = Array.isArray(value) ? value : [value];
          expect(values.length, `${ns}/${lng}:${key}`).toBeGreaterThan(0);
          for (const item of values) {
            expect(typeof item === "string" && item.trim() !== "", `${ns}/${lng}:${key}`).toBe(
              true,
            );
          }
        }
      }
    }
  });
});
