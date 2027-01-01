/**
 * Types the "livepages" namespace (plan 54): `t()` keys are checked against
 * en.json.
 */
import type catalogue from "./en.json";

declare module "i18next" {
  interface ResourceNamespaceMap {
    livepages: typeof catalogue;
  }
}
