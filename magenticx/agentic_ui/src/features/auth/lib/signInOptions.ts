import type { AuthConfig } from "@/shared/lib/types";
import type { IdpBrand } from "@/shared/lib/idpBrands";

/**
 * One button on the sign-in page.
 *
 * `id` is the provider sent as `?provider=`; null means "the bridge's only
 * one" (an older bridge, or no answer yet), which sends no parameter at all.
 * `kind` picks the look: "entra" is Microsoft's own button, "oidc" a neutral
 * one; `label` names the button ("Sign in with {{label}}"); `brand` gives a
 * supported IdP its own mark and accent (null: the neutral key).
 */
export type SignInOption = {
  id: string | null;
  label: string;
  kind: "entra" | "oidc";
  brand: IdpBrand | null;
};

// The button the page has always had: Microsoft, the bridge's default provider.
const MICROSOFT_ONLY: SignInOption[] = [{ id: null, label: "Microsoft", kind: "entra", brand: "microsoft" }];

/**
 * The sign-in buttons for a `/auth/config` answer, in the bridge's order.
 *
 * Without an answer (the request failed) the page keeps today's single
 * Microsoft button: it starts the bridge's default flow, so it still works on a
 * bridge that only runs another provider. An older bridge with no `providers`
 * list names its one provider instead; a generic OIDC one gets the neutral
 * button. A provider of unknown kind is neutral, never shown as Microsoft.
 */
export function signInOptions(config: AuthConfig | null): SignInOption[] {
  if (!config) return MICROSOFT_ONLY;
  if (config.providers.length > 0) {
    return config.providers.map((provider) => ({
      id: provider.id,
      label: provider.label,
      kind: provider.kind === "entra" ? "entra" : "oidc",
      // Microsoft's mark only ever on an Entra provider.
      brand: provider.kind === "entra" ? "microsoft" : provider.brand === "microsoft" ? null : provider.brand,
    }));
  }
  if (config.identityProvider === "oidc") return [{ id: null, label: "", kind: "oidc", brand: null }];
  return MICROSOFT_ONLY;
}

/**
 * The options with the first choice first: the provider this browser last
 * signed in with, when it is still offered; otherwise the bridge's order as is.
 */
export function firstChoiceFirst(options: readonly SignInOption[], lastUsed: string | null): SignInOption[] {
  const index = lastUsed ? options.findIndex((option) => option.id === lastUsed) : -1;
  if (index <= 0) return [...options];
  return [options[index], ...options.slice(0, index), ...options.slice(index + 1)];
}

/** Whether every option is Microsoft — the page's texts may then name it. */
export const microsoftOnly = (options: readonly SignInOption[]): boolean =>
  options.length > 0 && options.every((option) => option.kind === "entra");

/** A stable React key / busy marker for an option (null id = the default flow). */
export const signInOptionKey = (option: SignInOption): string => option.id ?? "default";
