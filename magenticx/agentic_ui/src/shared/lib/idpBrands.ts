/**
 * The identity providers with a sign-in mark of their own (`shared/ui/idp-logo`).
 *
 * Kept apart from the component so the logo module exports components only.
 * Most marks take the text colour of the button or chip they sit in, so they
 * read on both faces; a provider whose own colour reads on both keeps it. That
 * colour is the provider's brand colour, not the app's theme, which is why it
 * is a fixed value and not a semantic token (like Microsoft's squares).
 */

/** The providers with a mark of their own; any other IdP gets the neutral key. */
export type IdpBrand =
  | "microsoft"
  | "keycloak"
  | "authentik"
  | "zitadel"
  | "authelia"
  | "google"
  | "aws"
  | "oracle";

/** A mark drawn in its brand colour instead of the surrounding text colour. */
export const IDP_MARK_COLOR: Partial<Record<IdpBrand, string>> = {
  authentik: "#FD4B2D",
  oracle: "#F80000",
};
