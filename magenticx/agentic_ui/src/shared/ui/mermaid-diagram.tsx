/**
 * Mermaid diagrams outside the chat: in a Markdown file, in the canvas and in
 * the file preview. The chat's answers are drawn by Streamdown, which exports
 * no diagram component to reuse; these share its configuration
 * (`shared/lib/mermaid.ts`) and its frame (`styles/markdown.css`), so a diagram
 * looks the same in both.
 *
 * `MermaidDiagram` is the whole thing for a read-only page; the canvas puts the
 * same pieces together itself, around the code it can edit.
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useMermaidDiagram } from "@/shared/hooks/useMermaidDiagram";
import { diagramTitle } from "@/shared/lib/mermaid";
import { cn } from "@/shared/lib/utils";
import { Skeleton } from "@/shared/ui/skeleton";

/** The drawing on its white card, scaled down to the column; one image for a screen reader. */
export function DiagramFigure({
  svg,
  code,
  className,
}: {
  svg: string;
  code: string;
  className?: string;
}) {
  const { t } = useTranslation("common");
  const title = diagramTitle(code);
  return (
    <div
      className={cn(
        "diagram-frame not-prose rounded-xl border p-4 animate-in fade-in-0 duration-200 motion-reduce:animate-none",
        className,
      )}
    >
      <div
        role="img"
        aria-label={title ? t("diagram.named", { title }) : t("diagram.label")}
        className="diagram-chart"
        // Mermaid's own output, sanitized by it (`securityLevel: strict`).
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  );
}

/** Holds the diagram's place while the library loads and draws it. */
export function DiagramPlaceholder({ className }: { className?: string }) {
  const { t } = useTranslation("common");
  return (
    <Skeleton
      role="status"
      aria-label={t("diagram.drawing")}
      className={cn("h-40 w-full rounded-xl", className)}
    />
  );
}

/** Why the code is on the page and not a diagram. */
export function DiagramNote({ className }: { className?: string }) {
  const { t } = useTranslation("common");
  return (
    <p role="status" className={cn("text-[13px] text-muted-foreground", className)}>
      {t("diagram.failed")}
    </p>
  );
}

/** A diagram to read; `children` is its code block, shown when it cannot be drawn. */
export function MermaidDiagram({ code, children }: { code: string; children: ReactNode }) {
  const drawing = useMermaidDiagram(code);
  if (drawing.status === "drawn") {
    return <DiagramFigure svg={drawing.svg} code={code} className="my-4" />;
  }
  if (drawing.status === "drawing") return <DiagramPlaceholder className="my-4" />;
  return (
    <>
      {children}
      {drawing.status === "failed" ? <DiagramNote className="not-prose mb-4 mt-1.5" /> : null}
    </>
  );
}
