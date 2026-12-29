/**
 * The plan of the answer being worked on, at the foot of the conversation: the
 * reader follows the steps without opening the side panel. It goes when the
 * answer ends or a new message starts another one; from then on the plan is in
 * the side panel (the latest) and its full view (every question's). Folded, it
 * keeps the step being worked on in its one line.
 */
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronDown } from "lucide-react";

import { planProgressLabel, type PlanAnswer } from "@/features/chat/lib/conversationPlans";
import { cn } from "@/shared/lib/utils";
import { PlanIcon } from "@/shared/ui/plan-icon";
import { Collapse } from "../Collapse";
import { PlanStepList } from "./PlanStepList";

export function LivePlan({ plan }: { plan: PlanAnswer | null }) {
  const reduceMotion = useReducedMotion();
  const away = reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8 };
  return (
    <AnimatePresence initial={false}>
      {plan ? (
        <motion.div
          key={plan.id}
          initial={away}
          animate={{ opacity: 1, y: 0, transition: { duration: 0.25, ease: "easeOut" } }}
          exit={{ ...away, transition: { duration: 0.15, ease: "easeIn" } }}
        >
          <PlanCard plan={plan} />
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function PlanCard({ plan }: { plan: PlanAnswer }) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(true);
  const listId = useId();
  const now = plan.steps[plan.activeIndex]?.content;
  return (
    <section
      aria-label={t("panel.tab.plan")}
      data-testid="live-plan"
      className="rounded-2xl border border-border/70 bg-card p-1.5"
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-left text-[13px] text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring [@media(pointer:coarse)]:h-11"
      >
        <PlanIcon className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-foreground">{t("panel.tab.plan")}</span>
          {!open && now ? ` · ${now}` : null}
        </span>
        <span className="shrink-0 text-xs tabular-nums">{planProgressLabel(plan)}</span>
        <ChevronDown
          aria-hidden
          className={cn("h-3.5 w-3.5 shrink-0 transition-transform duration-200", !open && "-rotate-90")}
        />
      </button>
      <Collapse open={open} id={listId}>
        {/* A long plan scrolls inside its card, so it never pushes the answer off the screen. */}
        <div className="scrollbar-muted max-h-[min(20rem,40dvh)] overflow-y-auto">
          <PlanStepList steps={plan.steps} label={t("panel.tab.plan")} />
        </div>
      </Collapse>
    </section>
  );
}
