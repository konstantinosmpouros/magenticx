import type * as React from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/shared/ui/context-menu";
import type { WorkflowCanvasMenuItem, WorkflowCanvasMenuSection } from "@/shared/lib/types";

function MenuItem({ item }: { item: WorkflowCanvasMenuItem }) {
  const Icon = item.icon;
  if (item.sub) {
    const sub = item.sub;
    return (
      <ContextMenuSub>
        <ContextMenuSubTrigger disabled={item.disabled} className="gap-2 px-2 py-[0.3rem] text-[12.5px] data-[disabled]:opacity-50">
          {Icon ? <Icon className="h-3.5 w-3.5 opacity-80" aria-hidden /> : null}
          {item.label}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="wf-dense-menu w-40 p-1">
          <ContextMenuRadioGroup value={sub.value} onValueChange={sub.onChange}>
            {sub.options.map((option) => (
              <ContextMenuRadioItem key={option.id} value={option.id} className="py-[0.3rem] pl-7">
                {option.label}
              </ContextMenuRadioItem>
            ))}
          </ContextMenuRadioGroup>
        </ContextMenuSubContent>
      </ContextMenuSub>
    );
  }
  if (item.items) {
    return (
      <ContextMenuSub>
        <ContextMenuSubTrigger disabled={item.disabled} className="gap-2 px-2 py-[0.3rem] text-[12.5px] data-[disabled]:opacity-50">
          {Icon ? <Icon className="h-3.5 w-3.5 opacity-80" aria-hidden /> : null}
          {item.label}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="wf-dense-menu w-52 p-1">
          {item.items.map((child) => (
            <MenuItem key={child.id} item={child} />
          ))}
        </ContextMenuSubContent>
      </ContextMenuSub>
    );
  }
  return (
    <ContextMenuItem
      onSelect={item.onSelect}
      disabled={item.disabled}
      variant={item.destructive ? "destructive" : "default"}
      data-item={item.id}
    >
      {Icon ? <Icon aria-hidden /> : null}
      {item.label}
      {item.kbd ? <ContextMenuShortcut className="text-[11px] tracking-normal">{item.kbd}</ContextMenuShortcut> : null}
    </ContextMenuItem>
  );
}

/**
 * The canvas's right-click menu (plan 50 §3.2.1): the app's Radix context
 * menu, dense, key hints on the right, opened at the pointer over the canvas
 * (`children`). Its rows (`sections`, from `lib/builder/canvasMenu`) are for
 * what the click landed on, which `onTarget` learns from the element first.
 * A phone (`disabled`) uses `CanvasMenuSheet` on a long press instead.
 */
export function CanvasContextMenu({
  children,
  sections,
  onTarget,
  disabled = false,
}: {
  children: React.ReactNode;
  sections: WorkflowCanvasMenuSection[];
  onTarget: (element: Element | null, x: number, y: number) => void;
  disabled?: boolean;
}) {
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger
        asChild
        disabled={disabled}
        onContextMenu={(event) => onTarget(event.target as Element, event.clientX, event.clientY)}
        // A touch long press is the canvas's own (it lifts a step first); Radix's would race it.
        onPointerDown={(event) => {
          if (event.pointerType !== "mouse") event.preventDefault();
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className="wf-dense-menu w-56 p-1"
        collisionPadding={12}
        data-testid="workflow-canvas-menu"
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        {sections.map((section, index) => (
          <div key={index} role="group" aria-label={section.label}>
            {index ? <ContextMenuSeparator /> : null}
            {section.label ? (
              <ContextMenuLabel className="px-2 pb-0.5 pt-1 text-[11px] font-medium text-muted-foreground">
                {section.label}
              </ContextMenuLabel>
            ) : null}
            {section.items.map((item) => (
              <MenuItem key={item.id} item={item} />
            ))}
          </div>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}
