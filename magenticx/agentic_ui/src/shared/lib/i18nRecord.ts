/**
 * Label tables that follow the interface language (plan 54).
 *
 * A `lib/` constant must never call `t()` at module load: the string would
 * freeze in the boot language. These helpers keep a constant's shape (a
 * record, an object with `label`) while reading each word from the catalogue
 * the moment it is used, so callers need not change.
 */

/** A record whose every value is read through `read(key)` when accessed. */
export function lazyRecord<K extends string>(keys: readonly K[], read: (key: K) => string): Record<K, string> {
  const record = {} as Record<K, string>;
  for (const key of keys) {
    Object.defineProperty(record, key, { enumerable: true, get: () => read(key) });
  }
  return record;
}

/** Joins names as a sentence does in the interface language: "a, b and c". */
export function joinWithAnd(items: readonly string[], and: (rest: string, last: string) => string): string {
  if (items.length <= 1) return items[0] ?? "";
  return and(items.slice(0, -1).join(", "), items[items.length - 1]!);
}
