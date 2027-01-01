import type { PlatformSkill } from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";

/**
 * The skills that ship with the app, in words. A skill's own name and
 * description are written for the agent ("docx", a long list of triggers);
 * a person reads "Word documents — create and edit .docx".
 */
const NAMED = ["docx", "pdf", "pptx", "workflows", "xlsx"] as const;

const isNamed = (name: string): name is (typeof NAMED)[number] => (NAMED as readonly string[]).includes(name);

/** A built-in skill's name on screen; one we have no words for keeps its own. */
export const builtInName = (name: string): string => (isNamed(name) ? i18n.t(`plugins:builtIn.${name}.name`) : name);

/** The line under it: that it is built in, and what it does. */
export const builtInLine = (skill: PlatformSkill): string =>
  `${i18n.t("plugins:builtIn.label")} · ${isNamed(skill.name) ? i18n.t(`plugins:builtIn.${skill.name}.line`) : skill.description}`;
