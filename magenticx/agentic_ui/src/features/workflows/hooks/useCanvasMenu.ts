import * as React from "react";

import type { WorkflowBuilderSelection, WorkflowCanvasMenu } from "@/shared/lib/types";
import { canvasTargetAt } from "@/features/workflows/lib/builder/canvasTargets";

/**
 * The canvas menu's state: what it was opened on (and where), and the
 * phone's sheet. A right-click aims it (`aim`, from the Radix trigger's
 * `contextmenu`; Radix then opens it at the pointer). A touch long-press
 * (`press`) opens the phone's sheet with the same rows, or on a wider screen
 * replays the press as a `contextmenu` on the element, so the desktop menu
 * opens there.
 */
export function useCanvasMenu({
  selection,
  labelOf,
  mobile,
}: {
  selection: WorkflowBuilderSelection;
  labelOf: (nodeId: string) => string;
  mobile: boolean;
}) {
  const [menu, setMenu] = React.useState<WorkflowCanvasMenu>({ x: 0, y: 0, target: { type: "pane" } });
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const latest = React.useRef({ selection, labelOf });
  latest.current = { selection, labelOf };

  const aim = React.useCallback((element: Element | null, x: number, y: number) => {
    const { selection: picked, labelOf: label } = latest.current;
    setMenu({ x, y, target: canvasTargetAt(element, picked, label) });
  }, []);

  const press = React.useCallback(
    (element: Element | null, x: number, y: number) => {
      if (mobile) {
        aim(element, x, y);
        setSheetOpen(true);
        return;
      }
      element?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }),
      );
    },
    [aim, mobile],
  );

  const closeSheet = React.useCallback(() => setSheetOpen(false), []);
  return { menu, aim, press, sheetOpen, closeSheet };
}
