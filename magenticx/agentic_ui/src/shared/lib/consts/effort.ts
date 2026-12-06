import type { EffortLevel } from "../types/agents";

/** What each effort level is called (the run-settings panel). */
export const EFFORT_LABELS: Record<EffortLevel, string> = {
  none: "No reasoning",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/** The level in a word: the run-settings button and the effort scale's stops. */
export const EFFORT_SHORT_LABELS: Record<EffortLevel, string> = {
  none: "Off",
  minimal: "Min",
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

/** The one-line hint of each level, beside the chosen one's name in the panel. */
export const EFFORT_HINTS: Record<EffortLevel, string> = {
  none: "Answers straight away",
  minimal: "Fastest",
  low: "Faster answers",
  medium: "Balanced",
  high: "Thinks longer",
  xhigh: "Deepest reasoning",
  max: "Most thorough, slowest",
};
