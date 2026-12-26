import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";
import { I18N_EXEMPT, I18N_RATCHET } from "./eslint.i18n-ratchet.js";

// What counts as a hard-coded UI string in a ratcheted file (plan 54): text
// with a letter in it, as JSX text, as a JSX child expression, or as the value
// of an attribute people read. Only direct values and the branches of a
// condition are checked, so a key passed to `t("…")` is never matched.
const UI_TEXT = "/[A-Za-z]/";
const UI_ATTRS =
  "/^(aria-label|aria-description|placeholder|title|alt|label|tooltip|description)$/";
const UI_STRING_MESSAGE =
  "Hard-coded UI text: put it in the locales catalogue and use t() (docs/development/i18n.md).";
const I18N_SELECTORS = [
  `JSXText[value=${UI_TEXT}]`,
  `JSXAttribute[name.name=${UI_ATTRS}] > Literal[value=${UI_TEXT}]`,
  `JSXAttribute[name.name=${UI_ATTRS}] > JSXExpressionContainer > Literal[value=${UI_TEXT}]`,
  `JSXAttribute[name.name=${UI_ATTRS}] > JSXExpressionContainer > :matches(ConditionalExpression, LogicalExpression) > Literal[value=${UI_TEXT}]`,
  `JSXAttribute[name.name=${UI_ATTRS}] > JSXExpressionContainer > ConditionalExpression > ConditionalExpression > Literal[value=${UI_TEXT}]`,
  `JSXAttribute[name.name=${UI_ATTRS}] > JSXExpressionContainer > TemplateLiteral > TemplateElement[value.raw=${UI_TEXT}]`,
  `JSXAttribute[name.name=${UI_ATTRS}] > JSXExpressionContainer > ConditionalExpression > TemplateLiteral > TemplateElement[value.raw=${UI_TEXT}]`,
  `:matches(JSXElement, JSXFragment) > JSXExpressionContainer > Literal[value=${UI_TEXT}]`,
  `:matches(JSXElement, JSXFragment) > JSXExpressionContainer > :matches(ConditionalExpression, LogicalExpression) > Literal[value=${UI_TEXT}]`,
  `:matches(JSXElement, JSXFragment) > JSXExpressionContainer > TemplateLiteral > TemplateElement[value.raw=${UI_TEXT}]`,
  `Property[key.name=/^(title|description)$/] > Literal[value=${UI_TEXT}]`,
].map((selector) => ({ selector, message: UI_STRING_MESSAGE }));

export default tseslint.config(
  { ignores: ["dist", "docs"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    // Translated files stay translated: the list lives in eslint.i18n-ratchet.js.
    files: I18N_RATCHET,
    ignores: I18N_EXEMPT,
    rules: {
      "no-restricted-syntax": ["error", ...I18N_SELECTORS],
    },
  },
);
