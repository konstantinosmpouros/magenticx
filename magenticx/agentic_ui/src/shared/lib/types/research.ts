import type { z } from "zod";
import type { ResearchPreferencesSchema } from "../schemas";

// ------------------------------------------------------
// Deep research (plan 06)
// ------------------------------------------------------

/**
 * What the Deep research mode reads of one answer (plan 06 P0): the report it
 * works on and its title, from the answer's `RESEARCH_PROGRESS` /
 * `RESEARCH_REPORT` card events. Null fields until the agent has named them.
 */
export type ResearchCardRef = {
  /** The report's canvas path (`/conversation/output/….md`): the result a follow-up continues. */
  documentPath: string | null;
  title: string | null;
};

/**
 * The user's research preferences (Settings → Research, plan 06): the deny
 * and allow lists are **enforced** by the agents service on every search and
 * read; prefer-primary is a **hint** to the model; the defaults answer the
 * depth and format questions when the user skips them.
 */
export type ResearchPreferences = z.infer<typeof ResearchPreferencesSchema>;
