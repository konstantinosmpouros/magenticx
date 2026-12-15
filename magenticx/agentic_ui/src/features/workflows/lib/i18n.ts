/**
 * The "workflows" namespace's keys as a type, and its translator for plain
 * modules (plan 54). A label constant in lib/ stores a `WorkflowsKey` and is
 * resolved at render with `t(key)`; a lib/ function that builds a sentence
 * calls `wt(key)` when it runs — never at module load.
 */
import type { ParseKeys, TOptions } from "i18next";

import { i18n } from "@/shared/lib/i18n";

export type WorkflowsKey = ParseKeys<"workflows">;

/** A "workflows" string in the language on screen, for code outside React. */
export const wt = (key: WorkflowsKey, options?: TOptions): string =>
  i18n.t(key, { ...options, ns: "workflows" }) as string;
