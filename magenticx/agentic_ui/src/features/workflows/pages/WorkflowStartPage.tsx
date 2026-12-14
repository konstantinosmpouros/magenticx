import { motion, useReducedMotion } from "framer-motion";
import { MessageSquareText, SquareDashedMousePointer } from "lucide-react";

import { PageHeader } from "@/shared/ui/page-header";
import { StartCard } from "@/shared/ui/start-card";

import { WORKFLOW_TEMPLATES } from "@/features/workflows/lib/starterTemplates";
import { DESCRIBE_IT_ENABLED } from "@/features/workflows/lib/consts";
import { BlankWorkflowArt } from "@/features/workflows/components/workflow_start_parts/BlankWorkflowArt";
import { BuilderChatArt } from "@/features/workflows/components/workflow_start_parts/BuilderChatArt";
import { WorkflowTemplateCard } from "@/features/workflows/components/workflow_start_parts/WorkflowTemplateCard";

/**
 * `/workflows/new` (plan 50 R1, the preview's `StartScreen`): how to start a
 * workflow. On top the big choices — **Blank workflow** (the builder's empty
 * canvas) and **Build it with the agent** (R10: a new chat with the Workflow
 * builder, `DESCRIBE_IT_ENABLED`) — then the starter
 * templates, each opening the builder seeded from it. Nothing is saved here:
 * the builder saves.
 */
export function WorkflowStartPage({
  onBack,
  onBlank,
  onTemplate,
  onDescribe,
  showDescribe = DESCRIBE_IT_ENABLED,
}: {
  /** Back to the Automations page's Workflows area. */
  onBack: () => void;
  onBlank: () => void;
  onTemplate: (templateId: string) => void;
  /** "Build it with the agent": only shown with `showDescribe` and a handler. */
  onDescribe?: () => void;
  showDescribe?: boolean;
}) {
  const describe = showDescribe && onDescribe ? onDescribe : null;
  const reduceMotion = useReducedMotion();
  const rise = (index: number) =>
    reduceMotion
      ? { initial: { opacity: 0 }, animate: { opacity: 1 } }
      : {
          initial: { opacity: 0, y: 14 },
          animate: { opacity: 1, y: 0 },
          transition: { duration: 0.42, delay: 0.06 + index * 0.07, ease: [0.22, 1, 0.36, 1] as const },
        };
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-background">
      <PageHeader
        back={{ label: "Automations", onClick: onBack }}
        title="New workflow"
        subtitle="Draw it on the canvas, or let the agent build it. Nothing runs until you save it."
      />
      <div className="px-4 sm:px-6">
        <div className="mx-auto w-full max-w-5xl pb-16">
          <div className="grid gap-4 md:grid-cols-2">
            <motion.div {...rise(0)}>
              <StartCard
                icon={<SquareDashedMousePointer className="h-5 w-5" aria-hidden />}
                title="Blank workflow"
                body="An empty canvas. Pick how it starts, then add steps."
                art={<BlankWorkflowArt />}
                onClick={onBlank}
              />
            </motion.div>
            {describe ? (
              <motion.div {...rise(1)}>
                <StartCard
                  icon={<MessageSquareText className="h-5 w-5" aria-hidden />}
                  title="Build it with the agent"
                  body="Tell the Workflow builder what should happen. It asks what it needs and hands you a draft to review."
                  art={<BuilderChatArt />}
                  onClick={describe}
                />
              </motion.div>
            ) : null}
          </div>

          <section className="mt-10" aria-labelledby="workflow-templates-heading">
            <h2
              id="workflow-templates-heading"
              className="mb-3 text-[15px] font-semibold text-foreground"
            >
              Or start from a template
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {WORKFLOW_TEMPLATES.map((template, index) => (
                <WorkflowTemplateCard
                  key={template.id}
                  template={template}
                  index={index}
                  onOpen={() => onTemplate(template.id)}
                />
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

export default WorkflowStartPage;
