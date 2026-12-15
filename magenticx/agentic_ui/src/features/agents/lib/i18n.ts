/**
 * The "agents" translator for code outside a component (plan 54). A `lib/`
 * function that writes UI text takes a `t` and defaults to this one, so a
 * component passes its own `t` (and lists it in its hooks' dependencies) while
 * a plain call still reads the language on screen. Never called at module load.
 */
import type { TFunction } from "i18next";

import { i18n } from "@/shared/lib/i18n";

export type AgentsT = TFunction<"agents">;

export const agentsT = (): AgentsT => i18n.getFixedT(null, "agents");
