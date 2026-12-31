import * as DropdownMenu from "@radix-ui/react-dropdown-menu";

import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/shared/ui/context-menu";
import { DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/shared/ui/dropdown-menu";
import type { RowMenuParts } from "@/features/chat/components/MoveToGroupMenu";

/**
 * The pieces a sidebar row's menu is made of, so its "⋯" menu and its right-click
 * menu render the same actions.
 */
export const DROPDOWN_PARTS: RowMenuParts = {
  Item: DropdownMenu.Item,
  Separator: DropdownMenu.Separator,
  Sub: DropdownMenu.Sub,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
};
export const CONTEXT_MENU_PARTS: RowMenuParts = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
  Sub: ContextMenuSub,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
};
