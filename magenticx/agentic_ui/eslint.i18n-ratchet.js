/**
 * The i18n guard (plan 54): every UI file is translated and must stay that
 * way. A matched file fails `npm run lint` on a hard-coded UI string (see the
 * `no-restricted-syntax` block in eslint.config.js). Phase 5 widened the
 * per-folder ratchet to all of `src/`.
 *
 * A string that is genuinely not UI copy (a brand name, a code sample) takes
 * `// eslint-disable-next-line no-restricted-syntax -- <why>`.
 */
export const I18N_RATCHET = ["src/**/*.{ts,tsx}"];

/**
 * Exempt on purpose: the legal pages stay English until a reviewed Greek text
 * exists (plan 54, Q5).
 */
export const I18N_EXEMPT = [
  "src/pages/CookiePolicy.tsx",
  "src/pages/DeleteAccount.tsx",
  "src/pages/PrivacyPolicy.tsx",
  "src/pages/TermsAndConditions.tsx",
];
