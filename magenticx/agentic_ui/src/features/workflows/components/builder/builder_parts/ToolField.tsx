import * as React from "react";
import { Check, ChevronsUpDown, Loader2, RotateCw, Search, Wrench } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import type { WorkflowToolInfo, WorkflowToolRef, WorkflowToolsState } from "@/shared/lib/types";
import { INPUT, INPUT_SM, SMALL_BUTTON } from "@/features/workflows/lib/builder/consts";
import {
  TOOL_CATEGORY_LABEL,
  findTool,
  groupTools,
  serverStatusText,
  toolGroupLabel,
  toolLabel,
} from "@/features/workflows/lib/builder/toolArgs";
import { useTranslation } from "react-i18next";

const ROW =
  "flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[hsl(var(--hover-surface))] focus-visible:bg-[hsl(var(--hover-surface))] focus-visible:outline-none";

/** A description's first line, for a one-line row. */
const firstLine = (text: string): string => text.split(/\r?\n/).find((line) => line.trim())?.trim() ?? "";

/** Move focus between the list's rows with the arrow keys (from the search box: into the list). */
function moveFocus(list: HTMLElement | null, from: Element | null, step: 1 | -1) {
  if (!list) return;
  const rows = Array.from(list.querySelectorAll<HTMLButtonElement>("button[data-tool-row]"));
  if (!rows.length) return;
  const at = rows.indexOf(from as HTMLButtonElement);
  const next = at < 0 ? (step === 1 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + step));
  rows[next].focus();
}

/**
 * A tool step's tool: a searchable list of the tools the step may call
 * (`GET /v1/workflows/tools`), grouped "Built-in" then by the user's own MCP
 * servers (plan 50 R9) — a server that did not answer says why, its group
 * empty — each row its name, a one-line description (an MCP server's own
 * text: plain text only) and whether it changes things; the picked tool's description sits under
 * the trigger. While the list loads the field says so; if it can't be loaded
 * (or no longer lists the picked tool) the current tool is shown as is, so
 * nothing is lost.
 */
export function ToolField({
  id,
  current,
  tools,
  onPick,
  invalid,
  describedBy,
}: {
  id: string;
  /** The tool the config names, or null. */
  current: WorkflowToolRef | null;
  tools: WorkflowToolsState;
  onPick: (tool: WorkflowToolInfo) => void;
  invalid?: boolean;
  describedBy?: string;
}) {
  const { t } = useTranslation(["workflows", "common"]);
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const list = React.useRef<HTMLDivElement>(null);

  if (!tools.data) {
    if (tools.isLoading) {
      return (
        <div
          id={id}
          className={cn(INPUT, "flex items-center gap-2 text-muted-foreground")}
          role="status"
          aria-busy="true"
        >
          <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />
          {t("toolField.loading")}
        </div>
      );
    }
    // The list is unavailable: the picked tool stays as it is.
    return (
      <div>
        <div id={id} className={cn(INPUT, "flex min-w-0 items-center gap-2 bg-muted/30")} aria-describedby={describedBy}>
          <span className={cn("min-w-0 flex-1 truncate", !current && "text-muted-foreground")}>
            {current ? toolLabel(current) : t("toolField.none")}
          </span>
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <p className="min-w-0 text-xs leading-relaxed text-muted-foreground">{t("toolField.loadFailed")}</p>
          <button type="button" className={SMALL_BUTTON} onClick={tools.retry}>
            <RotateCw className="h-3.5 w-3.5" aria-hidden />
            {t("toolField.retry")}
          </button>
        </div>
      </div>
    );
  }

  const catalog = tools.data;
  const picked = findTool(catalog.tools, current);
  const groups = groupTools(catalog.tools, query, catalog.servers);
  const pick = (tool: WorkflowToolInfo) => {
    setOpen(false);
    setQuery("");
    onPick(tool);
  };
  const missingNote = current && !picked
    ? current.source === "mcp" && !catalog.mcpAvailable
      ? t("toolField.keptNote")
      : t("toolField.goneNote")
    : null;
  const listId = `${id}-list`;

  return (
    <div className="min-w-0">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            className={cn(INPUT, "flex min-w-0 items-center gap-2 text-left")}
          >
            <span className={cn("min-w-0 flex-1 truncate", !current && "text-muted-foreground/80")}>
              {current ? toolLabel(picked ?? current) : t("toolField.choose")}
            </span>
            {picked ? (
              <span className="max-w-[40%] flex-shrink-0 truncate text-[11px] text-muted-foreground">
                {toolGroupLabel(picked)}
              </span>
            ) : null}
            <ChevronsUpDown className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[var(--radix-popover-trigger-width)] min-w-[16rem] max-w-[calc(100vw-2rem)] p-1.5"
        >
          <div className="relative mb-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              type="search"
              value={query}
              autoFocus
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  moveFocus(list.current, null, 1);
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  const first = groups[0]?.tools[0];
                  if (first) pick(first);
                }
              }}
              placeholder={t("toolField.search")}
              aria-label={t("toolField.search")}
              className={cn(INPUT_SM, "pl-8")}
            />
          </div>
          {!catalog.mcpAvailable ? (
            <p className="px-2 pb-1 text-xs leading-snug text-muted-foreground">
              {t("toolField.serversUnavailable")}
            </p>
          ) : null}
          <div
            ref={list}
            id={listId}
            role="listbox"
            aria-label={t("toolField.tools")}
            className="scrollbar-muted max-h-72 overflow-y-auto overscroll-contain"
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                moveFocus(list.current, document.activeElement, event.key === "ArrowDown" ? 1 : -1);
              }
            }}
          >
            {groups.length ? (
              groups.map((group) => {
                const trouble = serverStatusText(group.status);
                return (
                <div key={group.key} role="group" aria-label={group.label} className="py-1">
                  <p className="flex min-w-0 items-center gap-1.5 px-2 pb-0.5 pt-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                    <span className="truncate">{group.server ? `${group.label} · MCP` : group.label}</span>
                    {trouble ? (
                      <span className="flex min-w-0 items-center gap-1 normal-case tracking-normal text-[hsl(var(--warning))]">
                        <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-[hsl(var(--warning))]" aria-hidden />
                        <span className="truncate font-medium">{trouble}</span>
                      </span>
                    ) : null}
                  </p>
                  {!group.tools.length ? (
                    <p className="px-2 pb-1 text-xs text-muted-foreground">{t("toolField.serverUnavailable")}</p>
                  ) : null}
                  {group.tools.map((tool) => {
                    const selected = tool === picked;
                    const blurb = firstLine(tool.description);
                    return (
                      <button
                        key={`${tool.source}:${tool.name}`}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        data-tool-row
                        title={tool.description || tool.name}
                        onClick={() => pick(tool)}
                        className={ROW}
                      >
                        {group.server ? (
                          <McpServerTile name={group.label} size="sm" className="self-start mt-0.5" />
                        ) : (
                          <span className="mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center self-start rounded-md bg-muted text-muted-foreground" aria-hidden>
                            <Wrench className="h-3 w-3" />
                          </span>
                        )}
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-[13px] font-medium text-foreground">{toolLabel(tool)}</span>
                          {blurb ? <span className="truncate text-xs text-muted-foreground">{blurb}</span> : null}
                        </span>
                        {tool.category && tool.category !== "read" ? (
                          <span className="flex-shrink-0 text-[11px] font-medium text-[hsl(var(--warning))]">
                            {t(TOOL_CATEGORY_LABEL[tool.category])}
                          </span>
                        ) : null}
                        {selected ? <Check className="h-3.5 w-3.5 flex-shrink-0 text-primary" aria-hidden /> : null}
                      </button>
                    );
                  })}
                </div>
                );
              })
            ) : (
              <p className="px-2 py-3 text-xs text-muted-foreground">
                {catalog.tools.length ? t("toolField.noMatch") : t("toolField.noTools")}
              </p>
            )}
          </div>
        </PopoverContent>
      </Popover>
      {picked?.description ? (
        <p className="mt-1.5 line-clamp-3 break-words text-xs leading-relaxed text-muted-foreground">{picked.description}</p>
      ) : null}
      {missingNote ? <p className="mt-1.5 text-xs leading-relaxed text-[hsl(var(--warning))]">{missingNote}</p> : null}
    </div>
  );
}
