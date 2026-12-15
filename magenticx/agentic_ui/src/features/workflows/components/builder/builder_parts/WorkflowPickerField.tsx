import * as React from "react";
import { Check, ChevronsUpDown, Loader2, RotateCw } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/shared/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { useWorkflowList } from "@/features/workflows/hooks/useWorkflowList";
import { INPUT, SMALL_BUTTON } from "@/features/workflows/lib/builder/consts";
import { WORKFLOW_TRIGGER_KIND, pickableWorkflows } from "@/features/workflows/lib/builder/workflowTrigger";
import { KindTile } from "../../workflow_parts/KindTile";
import { useTranslation } from "react-i18next";

/**
 * One of the user's own workflows (`"x-widget": "workflow"`, plan 50 R9: the
 * source of "After a workflow"): a searchable list of their workflows by
 * name — never `selfId`, the workflow being edited — each saying whether it
 * is live (only live runs start the next one). One no longer listed (deleted)
 * stays shown by its id with a note.
 */
export function WorkflowPickerField({
  id,
  value,
  selfId,
  onChange,
  invalid,
  describedBy,
}: {
  id: string;
  /** The config's `workflow_id` ("" when none). */
  value: string;
  /** The workflow being edited: never offered. */
  selfId: string | null;
  onChange: (workflowId: string) => void;
  invalid?: boolean;
  describedBy?: string;
}) {
  const { t } = useTranslation(["workflows", "common"]);
  const list = useWorkflowList();
  const [open, setOpen] = React.useState(false);
  const options = React.useMemo(() => pickableWorkflows(list.workflows ?? [], selfId), [list.workflows, selfId]);
  const picked = (list.workflows ?? []).find((workflow) => workflow.id === value) ?? null;

  if (!list.workflows && list.isLoading) {
    return (
      <div id={id} className={cn(INPUT, "flex items-center gap-2 text-muted-foreground")} role="status" aria-busy="true">
        <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />
        {t("workflowPicker.loading")}
      </div>
    );
  }

  const note = !list.workflows
    ? t("workflowPicker.loadFailed")
    : value === selfId && value
      ? t("workflowPicker.self")
      : value && !picked
        ? t("workflowPicker.gone")
        : picked && picked.liveVersionNo === null
          ? t("workflowPicker.notLiveNote")
          : null;

  return (
    <div className="min-w-0">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            disabled={!list.workflows}
            className={cn(INPUT, "flex min-w-0 items-center gap-2.5 py-1.5 pl-1.5 text-left disabled:cursor-not-allowed")}
          >
            <KindTile kind={WORKFLOW_TRIGGER_KIND} size="sm" className="h-8 w-8" />
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate text-[13.5px] font-medium", !value && "text-muted-foreground/80")}>
                {picked?.name ?? (value || t("workflowPicker.pick"))}
              </span>
              {picked ? (
                <span className="block truncate text-[12px] text-muted-foreground">
                  {picked.liveVersionNo !== null ? t("workflowPicker.live", { n: picked.liveVersionNo }) : t("workflowPicker.notLive")}
                </span>
              ) : null}
            </span>
            <ChevronsUpDown className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[var(--radix-popover-trigger-width)] min-w-72 max-w-[calc(100vw-2rem)] p-0"
        >
          <Command>
            <CommandInput placeholder={t("workflowPicker.find")} />
            <CommandList className="max-h-80">
              <CommandEmpty>{options.length ? t("workflowPicker.noMatch") : t("workflowPicker.none")}</CommandEmpty>
              {options.length ? (
                <CommandGroup heading={t("workflowPicker.yours")}>
                  {options.map((workflow) => (
                    <CommandItem
                      key={workflow.id}
                      value={`${workflow.name} ${workflow.id}`}
                      onSelect={() => {
                        onChange(workflow.id);
                        setOpen(false);
                      }}
                      className="gap-2.5 py-2"
                    >
                      <KindTile kind={WORKFLOW_TRIGGER_KIND} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium">{workflow.name}</span>
                        <span className="block truncate text-[12px] text-muted-foreground">
                          {workflow.liveVersionNo !== null ? t("workflowPicker.live", { n: workflow.liveVersionNo }) : t("workflowPicker.notLive")}
                        </span>
                      </span>
                      {workflow.id === value ? <Check className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden /> : null}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {note ? (
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <p className="min-w-0 text-xs leading-relaxed text-[hsl(var(--warning))]">{note}</p>
          {!list.workflows ? (
            <button type="button" className={SMALL_BUTTON} onClick={list.retry}>
              <RotateCw className="h-3.5 w-3.5" aria-hidden />
              {t("toolField.retry")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
