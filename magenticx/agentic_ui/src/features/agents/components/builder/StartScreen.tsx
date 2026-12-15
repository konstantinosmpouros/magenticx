import { motion, useReducedMotion } from "framer-motion";
import { ArrowRight, FileUp, History, Workflow } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { StartCard } from "@/shared/ui/start-card";
import { mapIcon } from "@/shared/lib/consts/icons";
import { AGENT_TEMPLATES, teamSize, type AgentTemplate } from "@/features/agents/lib/agentTemplates";

/**
 * `/agents/new`: how to start — on the canvas, or from a YAML file. Two large
 * choices, each with a small picture of what it leads to; below them, starter
 * templates that open a ready-made agent and team on the canvas; and a way
 * back into an unsaved agent an earlier visit left behind.
 */
export function StartScreen({
  onCanvas,
  onImport,
  onResume,
  onTemplate,
  leftover,
}: {
  onCanvas: () => void;
  onImport: () => void;
  /** Open the unsaved agent an earlier visit left, as it was. */
  onResume: () => void;
  onTemplate: (id: string) => void;
  /** When an unsaved new agent is stored on this device: when it was saved. */
  leftover: string | null;
}) {
  const { t } = useTranslation("agents");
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
    <div data-tour="agent-start" className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-4 pb-10 sm:px-6">
      <div className="grid gap-4 md:grid-cols-2">
        <motion.div {...rise(0)}>
          <StartCard
            icon={<Workflow className="h-5 w-5" aria-hidden />}
            title={t("start.canvasTitle")}
            body={t("start.canvasBody")}
            art={<CanvasArt />}
            onClick={onCanvas}
            tour="agent-start-blank"
          />
        </motion.div>
        <motion.div {...rise(1)}>
          <StartCard
            icon={<FileUp className="h-5 w-5" aria-hidden />}
            title={t("builderPage.importYamlTitle")}
            body={t("start.importBody")}
            art={<YamlArt />}
            onClick={onImport}
          />
        </motion.div>
      </div>
      {leftover ? (
        <motion.button
          {...rise(2)}
          type="button"
          onClick={onResume}
          className="mx-auto inline-flex items-center gap-2 rounded-full border border-border/60 bg-muted/30 px-4 py-2 text-[13px] text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring"
        >
          <History className="h-3.5 w-3.5 text-primary" aria-hidden />
          {t("start.resume", { time: leftover })}
          <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        </motion.button>
      ) : null}
      <motion.section {...rise(3)} aria-labelledby="start-templates" className="flex flex-col gap-2.5">
        <div className="flex items-baseline justify-between gap-3 px-1">
          <h2 id="start-templates" className="text-sm font-semibold text-foreground">
            {t("start.templatesTitle")}
          </h2>
          <p className="hidden text-xs text-muted-foreground sm:block">
            {t("start.templatesHint")}
          </p>
        </div>
        <ul className="grid gap-2.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
          {AGENT_TEMPLATES.map((template) => (
            <li key={template.id}>
              <TemplateCard template={template} onClick={() => onTemplate(template.id)} />
            </li>
          ))}
        </ul>
      </motion.section>
    </div>
  );
}

/** A starter agent, compact: icon and name, one line on what it does, its team. */
/** Each starter template's card text ("agents" namespace); the template's own name is the fallback. */
const TEMPLATE_TEXT = {
  research: { name: "templates.research.name", blurb: "templates.research.blurb" },
  "report-studio": { name: "templates.reportStudio.name", blurb: "templates.reportStudio.blurb" },
  "code-review": { name: "templates.codeReview.name", blurb: "templates.codeReview.blurb" },
  product: { name: "templates.product.name", blurb: "templates.product.blurb" },
  "content-studio": { name: "templates.contentStudio.name", blurb: "templates.contentStudio.blurb" },
  "support-desk": { name: "templates.supportDesk.name", blurb: "templates.supportDesk.blurb" },
  "contract-review": { name: "templates.contractReview.name", blurb: "templates.contractReview.blurb" },
  "experiment-lab": { name: "templates.experimentLab.name", blurb: "templates.experimentLab.blurb" },
  hiring: { name: "templates.hiring.name", blurb: "templates.hiring.blurb" },
  "sales-outreach": { name: "templates.salesOutreach.name", blurb: "templates.salesOutreach.blurb" },
  tutor: { name: "templates.tutor.name", blurb: "templates.tutor.blurb" },
  "trip-planner": { name: "templates.tripPlanner.name", blurb: "templates.tripPlanner.blurb" },
} as const;

function TemplateCard({ template, onClick }: { template: AgentTemplate; onClick: () => void }) {
  const { t } = useTranslation("agents");
  const text = TEMPLATE_TEXT[template.id as keyof typeof TEMPLATE_TEXT] as
    | (typeof TEMPLATE_TEXT)[keyof typeof TEMPLATE_TEXT]
    | undefined;
  const name = text ? t(text.name) : template.name;
  const blurb = text ? t(text.blurb) : template.blurb;
  const Icon = mapIcon(template.icon);
  const draft = template.draft("");
  const guides = draft.files.length;
  return (
    <button
      type="button"
      onClick={onClick}
      title={blurb}
      className={cn(
        "group flex h-full w-full items-start gap-3 rounded-2xl border border-border/70 bg-card px-3.5 py-3 text-left",
        "transition-[border-color,box-shadow] duration-200 ease-out hover:border-primary/40 hover:shadow-[0_12px_28px_-22px_hsl(var(--primary)/0.5)]",
        "focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
      )}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/[0.1] text-primary">
        <Icon size={15} aria-hidden />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-sm font-semibold text-foreground">{name}</span>
          <ArrowRight
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 transition-[opacity,transform] duration-200 group-hover:translate-x-0.5 group-hover:opacity-100 group-focus-visible:opacity-100"
            aria-hidden
          />
        </span>
        <span className="line-clamp-1 text-xs text-muted-foreground">{blurb}</span>
        <span className="truncate pt-0.5 text-[11px] font-medium text-muted-foreground/80">
          {guides
            ? t("start.teamWithGuides", {
                team: t("start.subagents", { count: teamSize(draft) }),
                guides: t("start.guides", { count: guides }),
              })
            : t("start.subagents", { count: teamSize(draft) })}
        </span>
      </span>
    </button>
  );
}

/** A small team tree, in the canvas's own look. */
function CanvasArt() {
  const card = "absolute rounded-xl border border-border/80 bg-card shadow-[0_6px_16px_-10px_hsl(var(--foreground)/0.35)]";
  return (
    <div className="relative h-32 w-64">
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 256 128" fill="none">
        <path
          d="M128 34 V48 Q128 56 120 56 H68 Q60 56 60 64 V76 M128 48 Q128 56 136 56 H188 Q196 56 196 64 V76 M60 98 V104"
          stroke="hsl(var(--primary) / 0.38)"
          strokeWidth="1.5"
        />
      </svg>
      <div className={cn(card, "left-[78px] top-[8px] flex h-[26px] w-[100px] items-center gap-1.5 border-primary/50 px-2")}>
        <span className="h-3 w-3 rounded-md bg-primary/30" />
        <span className="h-1.5 w-12 rounded-full bg-foreground/25" />
      </div>
      {[
        { left: 18, top: 76 },
        { left: 154, top: 76 },
      ].map((pos) => (
        <div key={pos.left} className={cn(card, "flex h-[22px] w-[84px] items-center gap-1.5 px-2")} style={pos}>
          <span className="h-2.5 w-2.5 rounded-full bg-primary/25" />
          <span className="h-1.5 w-10 rounded-full bg-foreground/20" />
        </div>
      ))}
      <div
        className="absolute flex h-[16px] w-[16px] items-center justify-center rounded-full border border-primary/40 bg-card text-[11px] font-semibold leading-none text-primary"
        style={{ left: 52, top: 104 }}
      >
        +
      </div>
    </div>
  );
}

/** A few lines of YAML, in the YAML view's colours. */
function YamlArt() {
  const line = (indent: number, key: number, value: number, dash = false) => (
    <span className="flex items-center gap-1.5" style={{ paddingLeft: indent * 10 }}>
      {dash ? <span className="h-1 w-1.5 rounded-full bg-muted-foreground/50" /> : null}
      <span className="h-1.5 rounded-full bg-primary/55" style={{ width: key }} />
      <span className="h-1.5 rounded-full bg-[hsl(var(--success)/0.5)]" style={{ width: value }} />
    </span>
  );
  return (
    <div className="flex w-56 flex-col gap-2 rounded-xl border border-border/80 bg-card px-4 py-3.5 shadow-[0_6px_16px_-10px_hsl(var(--foreground)/0.35)]">
      {line(0, 26, 70)}
      {line(0, 40, 54)}
      {line(0, 34, 0)}
      {line(1, 28, 48, true)}
      {line(2, 44, 60)}
      {line(2, 30, 36)}
    </div>
  );
}
