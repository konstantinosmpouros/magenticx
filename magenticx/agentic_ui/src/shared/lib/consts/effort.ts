import type { EffortLevel } from "../types/agents";
import { i18n } from "../i18n";
import { lazyRecord } from "../i18nRecord";

const LEVELS: readonly EffortLevel[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** What each effort level is called (the run-settings panel). */
export const EFFORT_LABELS: Record<EffortLevel, string> = lazyRecord(LEVELS, (level) =>
  i18n.t(`common:lib.effort.${level}.label`),
);

/** The level in a word: the run-settings button and the effort scale's stops. */
export const EFFORT_SHORT_LABELS: Record<EffortLevel, string> = lazyRecord(LEVELS, (level) =>
  i18n.t(`common:lib.effort.${level}.short`),
);

/** The one-line hint of each level, beside the chosen one's name in the panel. */
export const EFFORT_HINTS: Record<EffortLevel, string> = lazyRecord(LEVELS, (level) =>
  i18n.t(`common:lib.effort.${level}.hint`),
);
