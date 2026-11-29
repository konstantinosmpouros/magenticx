/**
 * Any Lucide icon by its kebab-case name, loaded on demand.
 *
 * An agent's icon is a Lucide name (`banknote`, `brain-circuit`), and an agent
 * may wear any of the ~1,500. Importing them all would put every icon into the
 * first download (plan 45), so each is fetched as its own small chunk through
 * lucide-react's `dynamicIconImports` the first time it is drawn, then kept.
 * The name-to-loader map is itself a chunk of its own, fetched with the first
 * such icon.
 *
 * Agents saved before the full set was offered carry the PascalCase export
 * name instead (`BrainCircuit`, `BarChart3`); `toLucideIconName` reads both.
 */
import type { LucideIcon } from "lucide-react";

/** A loadable icon name: kebab-case, at most 64 characters. */
const ICON_NAME_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const MAX_ICON_NAME = 64;

/**
 * The PascalCase names the builder offered before the full set, where the
 * plain conversion does not give the icon's current name: `BarChart3` was
 * renamed `chart-column` (its old kebab name survives only as an alias).
 */
const RENAMED: Readonly<Record<string, string>> = { BarChart3: "chart-column" };

/**
 * The kebab-case Lucide name for a stored icon value, or `null` when it cannot
 * be one. Kebab names pass through; a PascalCase export name is converted
 * (`BrainCircuit` → `brain-circuit`, `Building2` → `building-2`). Whether the
 * icon exists is only known once the loader map is in (`loadLucideIcon`).
 */
export function toLucideIconName(value: string | null | undefined): string | null {
  const raw = (value ?? "").trim();
  if (!raw || raw.length > MAX_ICON_NAME) return null;
  if (Object.prototype.hasOwnProperty.call(RENAMED, raw)) return RENAMED[raw];
  // A hyphen before each capital or first digit after a lowercase letter, the
  // reverse of Lucide's own naming (`building-2` is `Building2`, `move-3d` `Move3d`).
  const kebab = /[A-Z]/.test(raw) ? raw.replace(/([a-z])([A-Z0-9])/g, "$1-$2").toLowerCase() : raw;
  return ICON_NAME_RE.test(kebab) ? kebab : null;
}

type IconModule = { default: LucideIcon };
type IconImports = Readonly<Record<string, () => Promise<IconModule>>>;

let importsRequest: Promise<IconImports> | null = null;
/** Icons already loaded, and names known not to be icons (`null`). */
const loaded = new Map<string, LucideIcon | null>();
const pending = new Map<string, Promise<LucideIcon | null>>();

function iconImports(): Promise<IconImports> {
  if (!importsRequest) {
    importsRequest = import("lucide-react/dynamicIconImports").then(
      (module) => module.default as unknown as IconImports,
    );
    // A failed chunk fetch (offline, a redeploy) is not remembered, so the
    // next draw tries again.
    importsRequest.catch(() => {
      importsRequest = null;
    });
  }
  return importsRequest;
}

/** The icon if it has been loaded already: `undefined` when not yet known. */
export function peekLucideIcon(name: string): LucideIcon | null | undefined {
  return loaded.get(name);
}

/**
 * The icon called `name` (kebab-case), or `null` when Lucide has none by that
 * name or it could not be fetched. One request per name, however many places
 * draw it at once.
 */
export function loadLucideIcon(name: string): Promise<LucideIcon | null> {
  if (loaded.has(name)) return Promise.resolve(loaded.get(name) ?? null);
  const inFlight = pending.get(name);
  if (inFlight) return inFlight;
  const request = iconImports()
    .then((imports) => {
      // Own keys only: "constructor" must not reach Object.prototype.
      if (!Object.prototype.hasOwnProperty.call(imports, name)) {
        loaded.set(name, null);
        return null;
      }
      return imports[name]().then((module) => {
        loaded.set(name, module.default);
        return module.default;
      });
    })
    .catch(() => null)
    .finally(() => pending.delete(name));
  pending.set(name, request);
  return request;
}
