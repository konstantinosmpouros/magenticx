/**
 * Types i18next for the whole app (plan 54): the "common" namespace (this
 * folder's en.json) and the scalar options. Every other namespace types itself
 * in its own `locales/i18next.d.ts` (ResourceNamespaceMap).
 */
import type catalogue from "./en.json";

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "common";
    returnNull: false;
  }
  interface ResourceNamespaceMap {
    common: typeof catalogue;
  }
}
