import { i18n } from "@/shared/lib/i18n";
import { providerStateChip, shortDate } from "@/shared/lib/providers";
import type { CustomServerModel, Provider } from "@/shared/lib/types";

/**
 * What a provider's row in Settings → Providers says and offers, per
 * state (plan 47 §3.2). Kept apart from the row so the rule "only the actions
 * a state allows" is one table, readable and testable without rendering. The
 * words come from the "settings" catalogue at call time (the row's render).
 */

/** The states a provider can be switched on or off from. */
export const SWITCHABLE_PROVIDER_STATES: ReadonlySet<Provider["state"]> = new Set([
  "validated",
  "active",
  "inactive",
]);

export type ProviderRowAction = {
  id: "test" | "edit" | "replace" | "remove";
  label: string;
};

/**
 * The row's text actions. Test while there is a key to test (not once it is
 * off: turning it on is the next step); Replace key while it works or is
 * untested (a rejected key gets its own Replace button); Remove once set up.
 */
export function providerRowActions(
  provider: Pick<Provider, "state" | "needsKey"> & Partial<Pick<Provider, "kind">>,
): ProviderRowAction[] {
  const { state } = provider;
  const live = state === "configured" || state === "validated" || state === "active";
  const actions: ProviderRowAction[] = [];
  if (provider.kind === "custom") {
    // The user's own server: also Edit (name, address), and a key can be
    // added to a server that was saved without one.
    if (live) actions.push({ id: "test", label: i18n.t("settings:providers.actions.test") });
    actions.push({ id: "edit", label: i18n.t("common:actions.edit") });
    if (!provider.needsKey) actions.push({ id: "replace", label: i18n.t("settings:providers.actions.addKey") });
    else if (live) actions.push({ id: "replace", label: i18n.t("settings:providers.actions.replaceKey") });
    actions.push({ id: "remove", label: i18n.t("common:actions.remove") });
    return actions;
  }
  if (live) actions.push({ id: "test", label: i18n.t("settings:providers.actions.test") });
  if (live && provider.needsKey) actions.push({ id: "replace", label: i18n.t("settings:providers.actions.replaceKey") });
  if (state !== "not_configured") actions.push({ id: "remove", label: i18n.t("common:actions.remove") });
  return actions;
}

/** "1 model", "42 models". */
export function modelCountLabel(count: number): string {
  return i18n.t("settings:providers.modelCount", { count });
}

/** What a removal toast says, for a provider and a custom server alike. */
export const providerRemovedDescription = (): string => i18n.t("settings:providers.removedBody");

/** "42 models · tested 3 Dec · key ends in abcd · added 1 Dec": the row's facts line. */
export function providerFactsLine(provider: Provider): string {
  if (provider.state === "not_configured") {
    return provider.needsKey
      ? i18n.t("settings:providers.facts.needsKey")
      : i18n.t("settings:providers.facts.noKey");
  }
  const facts: string[] = [];
  // A custom server is told apart by its address (its name is the user's own).
  if (provider.kind === "custom" && provider.baseUrlHost) facts.push(provider.baseUrlHost);
  if (provider.state === "configured") facts.push(i18n.t("settings:providers.facts.notTested"));
  else if (provider.state === "broken") {
    const checked = shortDate(provider.lastCheckedAt);
    facts.push(
      checked
        ? i18n.t("settings:providers.facts.rejectedOn", { date: checked })
        : i18n.t("settings:providers.facts.rejected"),
    );
  } else {
    facts.push(modelCountLabel(provider.modelCount));
    // "Validated 3 Dec" is already the chip's word for a validated provider.
    const validated = shortDate(provider.validatedAt);
    if (validated && provider.state !== "validated") {
      facts.push(i18n.t("settings:providers.facts.testedOn", { date: validated }));
    }
  }
  // An Anthropic key's workspace (not a secret: always shown when set).
  if (provider.workspaceId) facts.push(i18n.t("settings:providers.facts.workspace", { id: provider.workspaceId }));
  // The hint and date arrive only inside the fresh-sign-in window.
  if (provider.keyHint) facts.push(i18n.t("settings:providers.facts.keyEnds", { hint: provider.keyHint }));
  const added = shortDate(provider.createdAt);
  if (added) facts.push(i18n.t("settings:providers.facts.addedOn", { date: added }));
  return facts.join(" · ");
}

/**
 * What the minimal row says beside the name: a state word only where the
 * switch and the button do not already say it (validated, off, untested,
 * rejected), and one detail — a custom server's address, else the key's tail
 * (inside the fresh-sign-in window) or the model count once it works. Active
 * and not set up keep their word for screen readers only (`srOnly`).
 */
export function providerRowMeta(provider: Provider): {
  word: string | null;
  srOnly: boolean;
  detail: string | null;
  mono: boolean;
} {
  const { state } = provider;
  const quiet = state === "active" || state === "not_configured";
  const word = quiet ? null : providerStateChip(provider).label;
  if (state === "not_configured") return { word, srOnly: true, detail: null, mono: false };
  if (provider.kind === "custom" && provider.baseUrlHost) {
    return { word, srOnly: quiet, detail: provider.baseUrlHost, mono: false };
  }
  if (state !== "active") return { word, srOnly: false, detail: null, mono: false };
  return provider.keyHint
    ? { word, srOnly: true, detail: `…${provider.keyHint}`, mono: true }
    : { word, srOnly: true, detail: modelCountLabel(provider.modelCount), mono: false };
}

/** The models of a custom server that cannot be offered yet: no context window is known. */
export function modelsNeedingContext(provider: Pick<Provider, "serverModels">): CustomServerModel[] {
  return (provider.serverModels ?? []).filter((model) => model.contextWindow === null);
}

/** The bounds the bridge accepts for a context window the user enters. */
export const CONTEXT_WINDOW_MIN = 1024;
export const CONTEXT_WINDOW_MAX = 10_000_000;

/**
 * A typed context window: "131072", "131,072", "128k" or "1m" → tokens (k = 1,000), or
 * null when it is not a whole number inside the bounds.
 */
export function parseContextWindow(text: string): number | null {
  const match = /^\s*([\d][\d,_ ]*)(\.\d+)?\s*([kKmM])?\s*$/.exec(text);
  if (!match) return null;
  const whole = Number(match[1].replace(/[,_ ]/g, ""));
  const value = Number(`${whole}${match[2] ?? ""}`);
  // "k" and "m" are read as 1,000 and 1,000,000: a little under a binary 128K is
  // the safe side (compaction starts earlier, never past the real window).
  const scale = match[3] ? (match[3].toLowerCase() === "k" ? 1000 : 1_000_000) : 1;
  if (!match[3] && match[2]) return null;
  const tokens = Math.round(value * scale);
  if (!Number.isFinite(tokens) || tokens < CONTEXT_WINDOW_MIN || tokens > CONTEXT_WINDOW_MAX) return null;
  return tokens;
}

/** Where a model's window came from, in the row's words. */
export function contextSourceLabel(source: CustomServerModel["contextSource"]): string {
  if (source === "server") return i18n.t("settings:providers.contextSource.server");
  if (source === "models.dev") return i18n.t("settings:providers.contextSource.modelsDev");
  if (source === "user") return i18n.t("settings:providers.contextSource.user");
  return "";
}

/**
 * Whether the fresh-sign-in window is known to be closed. The list carries no
 * flag for it (plan 47 §5): it shows a saved key's hint and date only inside
 * the window, so a saved key without them means closed. With no key saved
 * there is nothing to tell by, and the write goes first (a 403 then opens the
 * sign-in, still inside the browser's allowance for the click).
 */
export function windowKnownClosed(providers: readonly Provider[]): boolean {
  const saved = providers.filter((provider) => provider.state !== "not_configured" && provider.needsKey);
  return saved.length > 0 && saved.every((provider) => !provider.keyHint && !provider.createdAt);
}
