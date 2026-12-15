/**
 * Types the "automations" namespace (plan 54): `t()` keys are checked against
 * en.json. One of these sits beside every namespace's catalogues; nothing
 * central needs to change when a namespace is added.
 */
import type catalogue from "./en.json";

declare module "i18next" {
  interface ResourceNamespaceMap {
    automations: typeof catalogue;
  }
}
