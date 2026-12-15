import type * as React from "react";
import { FlaskConical, History, LayoutGrid, Play, Plus, Redo2, Rocket, Save, Scan, Settings2, StickyNote, Undo2 } from "lucide-react";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/shared/ui/command";
import { Dialog, DialogContent, DialogTitle } from "@/shared/ui/dialog";
import type { WorkflowNodeDef, WorkflowNodeKindInfo } from "@/shared/lib/types";
import { humanizeKind, nodeLabel } from "@/shared/lib/workflowKinds";
import { kindInfoOf } from "@/features/workflows/lib/builder/graph";
import { KindTile } from "../../workflow_parts/KindTile";
import { useTranslation } from "react-i18next";

export type CommandBarActions = {
  addStep: () => void;
  /** Null: no more notes (the cap) or a phone. */
  addNote: (() => void) | null;
  tidy: () => void;
  fit: () => void;
  undo: () => void;
  redo: () => void;
  /** Save the draft now (it also saves itself). */
  save: () => void;
  /** Publish the draft; null while it can't be (issues, nothing new). */
  publish: (() => void) | null;
  /** Open the workflow to run it (a saved one only). */
  run: (() => void) | null;
  /** Run the draft as a test (plan 50 R7). */
  testRun: () => void;
  history: (() => void) | null;
  settings: () => void;
  goTo: (nodeId: string) => void;
};

function Row({
  icon,
  label,
  kbd,
  disabled,
  onPick,
}: {
  icon: React.ReactNode;
  label: string;
  kbd?: string;
  disabled?: boolean;
  onPick: () => void;
}) {
  return (
    <CommandItem
      value={label}
      onSelect={onPick}
      disabled={disabled}
      className="gap-2.5 px-2 py-2.5 [&_svg]:!h-4 [&_svg]:!w-4 [&_svg]:text-muted-foreground"
    >
      {icon}
      <span>{label}</span>
      {kbd ? <CommandShortcut>{kbd}</CommandShortcut> : null}
    </CommandItem>
  );
}

/**
 * The builder's command bar (Ctrl/Cmd+K, plan 50 §3.2): the shadcn command
 * palette in a dialog. Build (add a step, add a note, tidy up, fit, undo / redo) · Run
 * (test run, open to run, save, version history, settings) · Go to step (every step:
 * picked, centred, its editor open). A row closes the bar, then runs.
 */
export function CommandBar({
  open,
  onOpenChange,
  nodes,
  catalog,
  canUndo,
  canRedo,
  actions,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nodes: readonly WorkflowNodeDef[];
  catalog: readonly WorkflowNodeKindInfo[];
  canUndo: boolean;
  canRedo: boolean;
  actions: CommandBarActions;
}) {
  const { t } = useTranslation("workflows");
  const run = (action: () => void) => () => {
    onOpenChange(false);
    // After the dialog has let go of focus (a picker opening wants it).
    window.setTimeout(action, 0);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg overflow-hidden p-0 shadow-lg" aria-describedby={undefined} data-testid="workflow-command-bar">
        <DialogTitle className="sr-only">{t("ws.commands")}</DialogTitle>
        <Command className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group]]:px-2 [&_[cmdk-input]]:h-12">
          <CommandInput placeholder={t("commands.placeholder")} />
          <CommandList className="max-h-[min(420px,60vh)]">
            <CommandEmpty>{t("commands.empty")}</CommandEmpty>
            <CommandGroup heading={t("commands.build")}>
              <Row icon={<Plus aria-hidden />} label={t("ws.addStepTip")} kbd="N" onPick={run(actions.addStep)} />
              {actions.addNote ? (
                <Row icon={<StickyNote aria-hidden />} label={t("ws.addNoteTip")} kbd="⇧S" onPick={run(actions.addNote)} />
              ) : null}
              <Row icon={<LayoutGrid aria-hidden />} label={t("commands.tidy")} disabled={!nodes.length} onPick={run(actions.tidy)} />
              <Row icon={<Scan aria-hidden />} label={t("commands.fit")} kbd="1" disabled={!nodes.length} onPick={run(actions.fit)} />
              <Row icon={<Undo2 aria-hidden />} label={t("canvasMenu.undo")} kbd="Ctrl Z" disabled={!canUndo} onPick={run(actions.undo)} />
              <Row icon={<Redo2 aria-hidden />} label={t("commands.redo")} kbd="Ctrl ⇧ Z" disabled={!canRedo} onPick={run(actions.redo)} />
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup heading={t("header.run")}>
              <Row icon={<FlaskConical aria-hidden />} label={t("canvasMenu.testRun")} onPick={run(actions.testRun)} />
              {actions.run ? <Row icon={<Play aria-hidden />} label={t("commands.openToRun")} onPick={run(actions.run)} /> : null}
              <Row icon={<Save aria-hidden />} label={t("commands.save")} kbd="Ctrl S" onPick={run(actions.save)} />
              {actions.publish ? <Row icon={<Rocket aria-hidden />} label={t("commands.publish")} onPick={run(actions.publish)} /> : null}
              {actions.history ? <Row icon={<History aria-hidden />} label={t("header.versionHistory")} onPick={run(actions.history)} /> : null}
              <Row icon={<Settings2 aria-hidden />} label={t("output.settings")} onPick={run(actions.settings)} />
            </CommandGroup>
            {nodes.length ? (
              <>
                <CommandSeparator />
                <CommandGroup heading={t("commands.goTo")}>
                  {nodes.map((node) => {
                    const label = nodeLabel(node, node.id);
                    const kind = kindInfoOf(catalog, node.kind)?.label ?? humanizeKind(node.kind);
                    return (
                      <CommandItem
                        key={node.id}
                        value={`go ${label} ${node.id}`}
                        onSelect={run(() => actions.goTo(node.id))}
                        className="gap-2.5 px-2 py-2"
                      >
                        <KindTile kind={node.kind} size="sm" />
                        <span className="truncate">{label}</span>
                        <span className="ml-auto text-[11px] text-muted-foreground">{kind}</span>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              </>
            ) : null}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
