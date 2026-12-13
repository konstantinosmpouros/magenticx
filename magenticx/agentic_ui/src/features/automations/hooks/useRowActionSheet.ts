import * as React from "react";

import type { AutomationRowActionSheet } from "@/shared/lib/types";

/**
 * Opens the Automations page's one action sheet (`RowActionSheetProvider`):
 * on a phone a row's ⋯ hands its actions here instead of opening a dropdown,
 * so the sheet sits over the whole page (not inside the row) with its drag
 * handle. Null outside the provider — the row then keeps its dropdown.
 */
export const RowActionSheetContext = React.createContext<
  ((sheet: AutomationRowActionSheet) => void) | null
>(null);

export const useRowActionSheet = () => React.useContext(RowActionSheetContext);
