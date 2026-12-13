import { Play } from "lucide-react";

import { SMALL_BUTTON } from "@/shared/lib/consts/panel";
import { Group, PanelSection, Row } from "@/shared/ui/panel";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

/** Why the step's own test cannot run yet. */
const NOT_YET = "Test runs arrive with draft mode";

/**
 * The wizard's Test step. Executing one step alone (and pinning its output)
 * needs test runs on the draft (plan 50 R7), which do not exist yet: the
 * button is shown, disabled, with the reason; nothing is faked. Until then a
 * whole run (Run in the header) shows each step's input and output.
 */
export function StepTestSection() {
  return (
    <PanelSection label="Test" description="Try this step on its own, with the earlier steps' last outputs.">
      <Group>
        <Row
          title="Execute this step"
          description="Not available yet."
          control={
            <Tooltip>
              <TooltipTrigger asChild>
                {/* A disabled button takes no pointer: the span carries the tooltip. */}
                <span tabIndex={0} className="inline-flex rounded-lg focus-ring" aria-label={`Execute: ${NOT_YET}`}>
                  <button type="button" disabled className={SMALL_BUTTON} aria-hidden tabIndex={-1}>
                    <Play className="h-3.5 w-3.5" aria-hidden />
                    Execute
                  </button>
                </span>
              </TooltipTrigger>
              <TooltipContent>{NOT_YET}</TooltipContent>
            </Tooltip>
          }
        />
      </Group>
      <p className="mt-3 text-xs leading-5 text-muted-foreground">
        Until then, run the whole workflow (Run, at the top) and open this step in the run to see what it was given
        and what it answered.
      </p>
    </PanelSection>
  );
}
