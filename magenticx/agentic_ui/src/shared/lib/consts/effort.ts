import type { EffortLevel } from "../types/agents";

/** The composer's effort picker: what each level is called. */
export const EFFORT_LABELS: Record<EffortLevel, string> = {
  none: "No reasoning",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/** The level as a phone-width composer shows it, where the full name would
 *  push the send button off screen. */
export const EFFORT_SHORT_LABELS: Record<EffortLevel, string> = {
  none: "Off",
  minimal: "Min",
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

/** The one-line hint under each level in the picker's menu. */
export const EFFORT_HINTS: Record<EffortLevel, string> = {
  none: "Answers straight away",
  minimal: "Fastest",
  low: "Faster answers",
  medium: "Balanced",
  high: "Thinks longer",
  xhigh: "Deepest reasoning",
  max: "Most thorough, slowest",
};
