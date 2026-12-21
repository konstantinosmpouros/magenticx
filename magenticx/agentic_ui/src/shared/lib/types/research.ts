import type { ResearchMode } from "./timeline";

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
  /** Research or Deep research: which of the two composer modes follows this answer up. */
  mode: ResearchMode;
};
