import * as React from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { AlertTriangle, CalendarClock, Pause, Pin, Plus, Power, RotateCcw, Trash2 } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { LiveBorder } from "@/shared/ui/live-border";
import type { WorkflowNodeCardData } from "@/shared/lib/types";
import { humanizeKind, kindMeta } from "@/shared/lib/workflowKinds";
import {
  HEADER_HANDLE_TOP,
  NODE_CARD,
  NODE_CARD_TB,
  branchHandleLeft,
  branchHandleTop,
  sourceHandleId,
} from "@/features/workflows/lib/nodeCard";
import { EXECUTION_STATUS_META } from "@/features/workflows/lib/status";
import { CANVAS_TOOL_BUTTON } from "@/features/workflows/lib/consts";
import { ERROR_BRANCH } from "@/shared/lib/workflowStepSettings";
import { TOOL_KIND } from "@/features/workflows/lib/builder/graph";
import { WORKFLOW_TRIGGER_KIND } from "@/features/workflows/lib/builder/workflowTrigger";
import { StatusChip } from "../workflow_view_parts/StatusChip";
import { useCardTextFit } from "@/features/workflows/hooks/useCardTextFit";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { NodeModelStatus } from "./NodeModelStatus";
import { useTranslation } from "react-i18next";

/** A hidden full-width copy of a text line, drawn from its `data-label`. */
const MEASURE_CLASS =
  "invisible pointer-events-none absolute left-0 top-0 whitespace-nowrap before:content-[attr(data-label)]";

type WorkflowNodeCardProps = NodeProps<Node<WorkflowNodeCardData>>;


/** Stop a click on the card's own control from also picking (or panning) the node. */
const own = (event: React.SyntheticEvent) => event.stopPropagation();

/**
 * "+" past a handle that leads nowhere yet (edit mode): a short stub line and
 * a round button (`CANVAS_TOOL_BUTTON`: the header's icon-button size); the
 * step picker opens there. Its 44px touch target is an invisible hit area,
 * the button keeps its desktop size.
 */
function AddAfterButton({
  direction,
  label,
  style,
  onClick,
}: {
  direction: "LR" | "TB";
  label: string;
  style: React.CSSProperties;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <span
      className={cn(
        "workflow-node-add pointer-events-none absolute z-10 flex items-center",
        direction === "LR" ? "-right-[48px] -translate-y-1/2 flex-row" : "-bottom-[44px] -translate-x-1/2 flex-col",
      )}
      style={style}
    >
      <span aria-hidden className={cn("bg-border", direction === "LR" ? "h-px w-5" : "h-4 w-px")} />
      <button
        type="button"
        className={cn(
          CANVAS_TOOL_BUTTON,
          "workflow-node-add-btn nodrag nopan pointer-events-auto border border-border bg-card text-muted-foreground shadow-[0_4px_12px_-6px_hsl(var(--foreground)/0.35)] transition-[color,border-color,background-color,transform] duration-150 hover:scale-110 hover:border-primary/60 hover:bg-primary hover:text-primary-foreground",
        )}
        aria-label={label}
        title={label}
        onClick={(event) => {
          own(event);
          onClick(event);
        }}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden />
      </button>
    </span>
  );
}

/**
 * The shared workflow node card — a React Flow custom node for both the run
 * view's graph and the builder's canvas, in the agent builder's visual
 * language (rounded card, soft top sheen, icon tile, small-caps kind over a
 * semibold label, hover lift, a primary ring when selected).
 *
 * Flow runs left → right: the target handle on the left (none on a trigger),
 * and on the right one source handle per branch, each on its own row with the
 * branch's name beside it — or a single plain handle when the node does not
 * branch. Geometry comes from lib/nodeCard, so the layout and the edges line
 * up with the handles exactly.
 *
 * `mode: "view"` overlays the run: a status chip (a spinner while running), a
 * travelling light round the border and a sweep across the card while it
 * runs, an amber pulse while it waits, green / red / muted when it ended, a
 * ×N badge when it ran more than once, "Retried" when its last try was not
 * its first, its taken branch lit, faded when the
 * run has not reached it. `mode: "edit"` shows the issue badge and, on hover,
 * focus or selection, the delete action (`onDelete`). A `subtitle` (the
 * schedule trigger's cadence and next run, or "Paused"; a tool step's tool) sits under the label
 * in either mode. Motion stops under
 * reduced motion (styles/workflow-flow.css).
 *
 * Too narrow for its kind and title in full (a crowded phone row), the card
 * steps down — never a half-truncated "SE…": the title alone, then icon-only
 * (the tile and its badges centred, no text; branch names stay), the full name
 * then its aria-label and the tile's tooltip (hooks/useCardTextFit).
 */
export function WorkflowNodeCard({ data, selected: flowSelected }: WorkflowNodeCardProps) {
  const { t } = useTranslation(["workflows", "common"]);
  const meta = kindMeta(data.kind);
  const Glyph = meta.icon;
  const status = data.mode === "view" ? (data.status ?? null) : null;
  const statusMeta = status ? EXECUTION_STATUS_META[status] : null;
  const selected = Boolean(data.selected || flowSelected);
  const count = data.executionCount ?? 0;
  const retried = data.mode === "view" && (data.attempt ?? 1) > 1;
  const issues = data.mode === "edit" ? (data.issueCount ?? 0) : 0;
  const kindLabel = data.kindInfo?.label ?? humanizeKind(data.kind);
  const editable = data.mode === "edit";
  const handleClass = cn("workflow-node-handle", !editable && "is-readonly");
  const label = data.label.trim();
  // A label that only repeats the kind shows once: the tile and its accent already say the kind.
  const sameAsKind = Boolean(label) && label.toLowerCase() === kindLabel.trim().toLowerCase();
  const tb = data.direction === "TB";
  const direction = tb ? "TB" : "LR";
  const headerHeight = tb ? NODE_CARD_TB.headerHeight : NODE_CARD.headerHeight;
  const sourcePosition = tb ? Position.Bottom : Position.Right;
  // A step with its plain output beside branches (an `error` path on a kind
  // that does not branch, plan 50 R6) keeps the plain handle: on a phone it
  // takes the first slot along the bottom.
  const plainOut = Boolean(data.plainOut) && data.branches.length > 0;
  const slots = data.branches.length + (plainOut ? 1 : 0);
  const slotOffset = plainOut ? 1 : 0;
  // Where a source handle sits: a branch row's middle (LR), or along the bottom (TB).
  const branchSpot = (index: number): React.CSSProperties =>
    tb
      ? { left: `${branchHandleLeft(index + slotOffset, slots) * 100}%` }
      : { top: branchHandleTop(index) };
  const plainSpot: React.CSSProperties = tb
    ? plainOut
      ? { left: `${branchHandleLeft(0, slots) * 100}%` }
      : {}
    : { top: HEADER_HANDLE_TOP };
  const targetSpot: React.CSSProperties = tb ? {} : { top: HEADER_HANDLE_TOP };
  const off = Boolean(data.off);
  // "+" past each source handle that leads nowhere yet (an end step has none).
  const outs = data.branches.length ? (plainOut ? ["", ...data.branches] : data.branches) : [""];
  const dangling =
    editable && data.onAdd && data.kind !== "end" ? outs.filter((branch) => !(data.wired ?? []).includes(branch)) : [];
  const shownLabel = label || data.nodeId || t("node.untitled");
  const fullName = sameAsKind || !label ? shownLabel : `${kindLabel}: ${shownLabel}`;
  const headerRef = React.useRef<HTMLDivElement>(null);
  const fit = useCardTextFit(headerRef, [kindLabel, shownLabel, sameAsKind, direction]);
  const iconOnly = fit === "icon";
  const kindClass = "text-[10px] font-semibold uppercase tracking-[0.16em]";
  const titleClass = cn("text-sm font-semibold tracking-tight", !label && "font-medium italic");
  const tile = (
    <span className="workflow-node-tile relative flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl">
      <Glyph className="h-[17px] w-[17px]" aria-hidden />
    </span>
  );

  return (
    <div
      className={cn(
        "workflow-node group/node relative h-full w-full",
        `workflow-node--${status ?? "idle"}`,
      )}
      style={{ "--wf-accent": meta.accent } as React.CSSProperties}
      data-testid={`workflow-node-${data.nodeId}`}
      data-status={status ?? "idle"}
      data-mode={data.mode}
      data-kind={meta.category}
      data-selected={selected ? "true" : "false"}
      data-dimmed={data.dimmed ? "true" : "false"}
      data-errors={data.hasErrors ? "true" : "false"}
      data-direction={direction}
      data-carried={data.carried ? "true" : undefined}
      data-off={off ? "true" : undefined}
      data-text-fit={fit}
      data-icon-only={iconOnly ? "true" : undefined}
      role={iconOnly ? "group" : undefined}
      aria-label={iconOnly ? fullName : undefined}
    >
      {status === "running" ? <LiveBorder /> : null}
      <div
        className={cn(
          "workflow-node-card agent-map-flow-card relative flex h-full flex-col overflow-hidden rounded-[1.1rem] border border-border/70 bg-card",
          // Turned off: dashed and faded; a run passes straight through it.
          off && "border-dashed",
        )}
      >
        <span className="pointer-events-none absolute inset-x-0 top-0 h-8 bg-gradient-to-b from-primary/[0.06] to-transparent" />
        {status === "running" ? (
          <span className="workflow-node-sweep pointer-events-none absolute inset-0" aria-hidden />
        ) : null}

        <div
          ref={headerRef}
          className={cn(
            "relative flex flex-shrink-0 items-center",
            tb ? "gap-2.5 px-2.5" : "gap-3 px-3",
            iconOnly && "justify-center",
          )}
          style={{ height: headerHeight }}
        >
          {/* The kind and the title at full width, hidden (CSS content, out of the DOM text): what hooks/useCardTextFit measures. */}
          <span
            aria-hidden
            data-measure="kind"
            data-label={sameAsKind ? "" : kindLabel}
            className={cn(MEASURE_CLASS, kindClass)}
          />
          <span
            aria-hidden
            data-measure="title"
            data-label={shownLabel}
            className={cn(MEASURE_CLASS, titleClass)}
          />
          {iconOnly ? (
            <TooltipProvider delayDuration={300}>
              <Tooltip>
                <TooltipTrigger asChild>{tile}</TooltipTrigger>
                <TooltipContent side="top" data-testid={`workflow-node-tooltip-${data.nodeId}`}>
                  {fullName}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ) : (
            tile
          )}
          <span
            data-text=""
            className={cn("workflow-node-text relative min-w-0 flex-1", iconOnly && "hidden")}
            aria-hidden={iconOnly || undefined}
          >
            <span
              className={cn(
                "workflow-node-kind block truncate",
                kindClass,
                (sameAsKind || fit !== "full") && "sr-only",
              )}
            >
              {kindLabel}
            </span>
            <span
              className={cn("block truncate", titleClass, label ? "text-foreground" : "text-muted-foreground")}
            >
              {shownLabel}
            </span>
            {data.subtitle ? (
              <span
                className="mt-px flex min-w-0 items-center gap-1 text-[11px] font-medium text-muted-foreground"
                title={data.subtitle}
                data-testid={`workflow-node-subtitle-${data.nodeId}`}
                data-paused={data.subtitlePaused ? "true" : "false"}
              >
                {data.subtitlePaused ? (
                  <Pause className="h-2.5 w-2.5 flex-shrink-0" aria-hidden />
                ) : data.kind === TOOL_KIND || data.kind === WORKFLOW_TRIGGER_KIND ? null : (
                  <CalendarClock
                    className="workflow-node-kind h-2.5 w-2.5 flex-shrink-0"
                    aria-hidden
                  />
                )}
                <span className="truncate">{data.subtitle}</span>
              </span>
            ) : editable && data.modelSpec ? (
              <NodeModelStatus nodeId={data.nodeId} spec={data.modelSpec} />
            ) : null}
          </span>
          {off ? (
            <span
              className="relative flex flex-shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-semibold text-muted-foreground"
              title={t("node.offTip")}
              data-testid={`workflow-node-off-${data.nodeId}`}
            >
              <Power className="h-3 w-3" aria-hidden />
              {t("afterTrigger.off")}
            </span>
          ) : null}
          {data.pinned ? (
            <span
              className="relative flex flex-shrink-0 items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[11px] font-semibold text-primary"
              title={t("node.pinnedTip")}
              data-testid={`workflow-node-pinned-${data.nodeId}`}
            >
              <Pin className="h-3 w-3" aria-hidden />
              {t("status.pinned")}
            </span>
          ) : null}
          {statusMeta ? <StatusChip meta={statusMeta} iconOnly className="relative" /> : null}
          {issues > 0 ? (
            <span
              className={cn(
                "relative flex flex-shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums",
                data.hasErrors
                  ? "bg-destructive/12 text-destructive"
                  : "bg-[hsl(var(--warning)/0.14)] text-[hsl(var(--warning))]",
              )}
              title={t("node.issues", { count: issues })}
              data-testid={`workflow-node-issues-${data.nodeId}`}
            >
              <AlertTriangle className="h-3 w-3" aria-hidden />
              {issues}
              <span className="sr-only"> {t("node.issueWord", { count: issues })}</span>
            </span>
          ) : null}
        </div>

        {data.branches.length && tb ? (
          <ul
            className="relative flex items-center border-t border-dashed border-border/70"
            style={{ height: NODE_CARD_TB.branchRowHeight }}
            aria-label={t("node.branches")}
          >
            {/* The plain output's slot: each name sits over its own handle. */}
            {plainOut ? <li aria-hidden className="flex-1" /> : null}
            {data.branches.map((branch) => {
              const taken = data.mode === "view" && data.takenBranch === branch;
              return (
                <li
                  key={branch}
                  className="flex min-w-0 flex-1 justify-center px-0.5"
                  data-branch={branch}
                  data-taken={taken ? "true" : "false"}
                >
                  <span
                    className={cn(
                      "workflow-node-branch truncate rounded-full px-1.5 py-px text-[10.5px] font-medium",
                      taken && "is-taken",
                      branch === ERROR_BRANCH && "is-error",
                    )}
                    title={branch}
                  >
                    {branch}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : data.branches.length ? (
          <ul
            className="relative border-t border-dashed border-border/70"
            style={{ paddingBlock: NODE_CARD.branchPadding }}
            aria-label={t("node.branches")}
          >
            {data.branches.map((branch) => {
              const taken = data.mode === "view" && data.takenBranch === branch;
              return (
                <li
                  key={branch}
                  className="flex items-center justify-end pr-3.5"
                  style={{ height: NODE_CARD.branchRowHeight }}
                  data-branch={branch}
                  data-taken={taken ? "true" : "false"}
                >
                  <span
                    className={cn(
                      "workflow-node-branch max-w-[75%] truncate rounded-full px-2 py-px text-[11px] font-medium",
                      taken && "is-taken",
                      branch === ERROR_BRANCH && "is-error",
                    )}
                    title={branch}
                  >
                    {branch}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>

      {count > 1 || retried ? (
        // Above the card's corner: "Retried" (its last try was not the first, plan 50 R6) and ×N.
        <span className="absolute -right-2 -top-2.5 z-10 flex items-center gap-1">
          {retried ? (
            <span
              className="flex items-center gap-1 rounded-full border border-[hsl(var(--warning)/0.4)] bg-card px-1.5 py-0.5 text-[11px] font-semibold text-[hsl(var(--warning))]"
              title={t("node.attempt", { attempt: data.attempt, count: (data.attempt ?? 1) - 1 })}
              data-testid={`workflow-node-attempt-${data.nodeId}`}
            >
              <RotateCcw className="h-3 w-3" aria-hidden />
              {t("node.retried")}
            </span>
          ) : null}
          {count > 1 ? (
            <span
              className="workflow-node-count rounded-full border border-border/70 bg-card px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-foreground"
              title={t("node.ranTimes", { count })}
              data-testid={`workflow-node-count-${data.nodeId}`}
            >
              ×{count}
            </span>
          ) : null}
        </span>
      ) : null}

      {editable && data.onDelete ? (
        <div className="workflow-node-reveal absolute -top-4 right-3 z-10 flex items-center rounded-full border border-border/70 bg-card p-0.5 shadow-[0_6px_16px_-10px_hsl(var(--foreground)/0.4)]">
          <button
            type="button"
            className={cn(
              CANVAS_TOOL_BUTTON,
              "nodrag nopan text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-destructive",
            )}
            aria-label={t("node.deleteNamed", { name: label || data.nodeId })}
            title={t("common:actions.delete")}
            onClick={(event) => {
              own(event);
              data.onDelete?.(data.nodeId);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      ) : null}

      {data.isTrigger ? null : (
        <Handle
          type="target"
          position={tb ? Position.Top : Position.Left}
          isConnectable={editable}
          className={cn(handleClass, "is-target")}
          style={targetSpot}
        />
      )}
      {/* The plain output first: an edge with no branch leaves by the first id-less source handle. */}
      {!data.branches.length || plainOut ? (
        <Handle
          type="source"
          position={sourcePosition}
          isConnectable={editable}
          className={handleClass}
          style={plainSpot}
        />
      ) : null}
      {data.branches.map((branch, index) => (
        <Handle
          key={branch}
          id={sourceHandleId(branch)}
          type="source"
          position={sourcePosition}
          isConnectable={editable}
          className={cn(
            handleClass,
            data.mode === "view" && data.takenBranch === branch && "is-taken",
            branch === ERROR_BRANCH && "is-error",
          )}
          style={branchSpot(index)}
        />
      ))}

      {dangling.map((branch) => {
        const index = data.branches.indexOf(branch);
        const spot = branch
          ? branchSpot(index)
          : tb
            ? { left: plainOut ? `${branchHandleLeft(0, slots) * 100}%` : "50%" }
            : { top: HEADER_HANDLE_TOP };
        return (
          <AddAfterButton
            key={branch || "out"}
            direction={direction}
            label={branch ? t("node.addOnBranch", { branch }) : t("node.addNext")}
            style={spot}
            onClick={(event) => data.onAdd?.(data.nodeId, branch || null, event.currentTarget.getBoundingClientRect())}
          />
        );
      })}
    </div>
  );
}

export default WorkflowNodeCard;
