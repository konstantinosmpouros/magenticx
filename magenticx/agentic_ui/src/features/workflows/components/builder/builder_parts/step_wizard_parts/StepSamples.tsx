import type * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import { Group, PanelSection, Row } from "@/shared/ui/panel";
import type { WorkflowPin, WorkflowStepSample } from "@/shared/lib/types";
import { PinnedChip } from "../../../workflow_parts/TestBadges";
import { ValueTree } from "../../../workflow_view_parts/ValueTree";

const EMPTY = "text-[13px] text-muted-foreground";

/**
 * The step's Output and Input (plan 50 R7; the preview's `DataSection`): what
 * its last run answered — or, with a pin, the pinned output test runs use,
 * marked "Pinned" — and the input it was given (its settings, with the
 * earlier steps' data filled in). Faded while an Execute is under way.
 */
export function StepSamples({
  sample,
  pin,
  busy,
  loading,
}: {
  sample: WorkflowStepSample | null;
  pin: WorkflowPin | null;
  busy: boolean;
  loading: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const execution = sample?.execution ?? null;
  const key = pin ? `pin:${pin.updatedAt}` : (execution?.executionId ?? "none") + (sample?.run.id ?? "");
  let output: React.ReactNode;
  if (pin) output = <ValueTree value={pin.output} label="Pinned output" />;
  else if (execution?.error) output = <p className="text-[13px] text-destructive">{execution.error.message}</p>;
  else if (execution && execution.output !== null && execution.output !== undefined)
    output = <ValueTree value={execution.output} label="Output" />;
  else output = <p className={EMPTY}>{loading ? "Looking for its last output…" : "No output yet. Execute the step to see one."}</p>;

  let input: React.ReactNode;
  if (execution?.pinned) input = <p className={EMPTY}>It used its pinned output, so it was given nothing.</p>;
  else if (execution && execution.input !== null && execution.input !== undefined)
    input = <ValueTree value={execution.input} label="Input" />;
  else input = <p className={EMPTY}>Nothing yet. Execute the step to see what it is given.</p>;

  return (
    <>
      <PanelSection label="Output" action={pin ? <PinnedChip /> : undefined}>
        <Group className={cn("transition-opacity", busy && "opacity-50")}>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={key}
              initial={reduceMotion ? false : { opacity: 0, y: 3 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? undefined : { opacity: 0 }}
              transition={{ duration: 0.16 }}
            >
              <Row className="slim-scrollbar max-h-72 overflow-auto">{output}</Row>
            </motion.div>
          </AnimatePresence>
        </Group>
      </PanelSection>
      <PanelSection label="Input">
        <Group className={cn("transition-opacity", busy && "opacity-50")}>
          <Row className="slim-scrollbar max-h-72 overflow-auto">{input}</Row>
        </Group>
      </PanelSection>
    </>
  );
}
