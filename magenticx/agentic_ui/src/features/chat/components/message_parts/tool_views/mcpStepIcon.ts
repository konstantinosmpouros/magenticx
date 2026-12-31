import { type ComponentType, createElement } from "react";

import { ServerMark } from "./ServerMark";

/**
 * A connector's mark as a step's icon: its server's own (the catalogue logo,
 * else the vendor site's), so a column of steps reads GitHub, Tavily, Exa at a
 * glance.
 */
export const mcpStepIcon = (logo: string | null, site: string | null): ComponentType<{ className?: string }> => {
  const StepMark = ({ className }: { className?: string }) => createElement(ServerMark, { logo, site, className });
  return StepMark;
};
