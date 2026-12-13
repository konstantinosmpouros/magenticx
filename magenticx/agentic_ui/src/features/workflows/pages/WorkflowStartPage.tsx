import { MessageSquareText, SquareDashedMousePointer, ArrowLeft } from "lucide-react";

import { WORKFLOW_TEMPLATES } from "@/features/workflows/lib/starterTemplates";
import { DESCRIBE_IT_ENABLED } from "@/features/workflows/lib/consts";
import { StartChoice } from "@/features/workflows/components/workflow_start_parts/StartChoice";
import { WorkflowTemplateCard } from "@/features/workflows/components/workflow_start_parts/WorkflowTemplateCard";

/**
 * `/workflows/new` (plan 50 R1, the preview's `StartScreen`): how to start a
 * workflow. On top the big choices — **Blank workflow** (the builder's empty
 * canvas) and, once the Workflow builder agent ships (R10, behind
 * `DESCRIBE_IT_ENABLED`), **Build it with the agent** — then the starter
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
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex h-14 flex-shrink-0 items-center gap-2 border-b border-border px-2 sm:px-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to Automations"
          className="touch-hit relative flex h-10 w-10 items-center justify-center rounded-xl text-muted-foreground transition-colors focus-ring [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] [@media(hover:hover)]:hover:text-foreground"
        >
          <ArrowLeft className="h-[18px] w-[18px]" aria-hidden />
        </button>
        <p className="flex-1 text-[15px] font-semibold tracking-tight text-foreground">
          New workflow
        </p>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 sm:px-8">
        <div className="mx-auto w-full max-w-[56rem] pb-16 pt-8 sm:pt-12">
          <h1 className="text-[22px] font-semibold tracking-tight text-foreground sm:text-[26px]">
            How do you want to start?
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">Nothing runs until you save it.</p>

          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <StartChoice
              index={0}
              icon={SquareDashedMousePointer}
              title="Blank workflow"
              blurb="An empty canvas. Pick how it starts, then add steps."
              onClick={onBlank}
            />
            {describe ? (
              <StartChoice
                index={1}
                icon={MessageSquareText}
                title="Build it with the agent"
                blurb="Tell the Workflow builder what should happen. It asks what it needs and hands you a draft to review."
                onClick={describe}
              />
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
