/**
 * AutocompleteInput: a free-text field that offers suggestions as you type,
 * in place of the browser's native `<input list>` + `<datalist>` dropdown.
 *
 * Composed from our Popover (anchored to the field, painted as a picker
 * surface, see shared/ui/picker-trigger) and the shadcn Command list (cmdk),
 * the shadcn combobox pattern, with one change: shadcn's combobox picks from
 * a fixed list behind a button, while this one keeps the field itself, so any
 * value can still be typed, as the datalist allowed.
 *
 * Behaviour:
 * - Typing filters the suggestions (case-insensitive "contains") and opens the
 *   list. A suggestion equal to the text is not offered again.
 * - ↓ / ↑ open the list with every suggestion (the text already in the field
 *   does not filter it) and walk it; Enter takes the highlighted suggestion.
 *   Until an arrow is pressed nothing is highlighted, so Enter after typing
 *   keeps exactly what was typed.
 * - Escape closes the list (Radix); a click on a suggestion takes it.
 * - Focus never leaves the field: the field is a `combobox` pointing at the
 *   list (`aria-controls`, `aria-activedescendant`).
 */
import * as React from "react";
import { useTranslation } from "react-i18next";

import type { PickerSurface } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { Command, CommandItem, CommandList } from "@/shared/ui/command";
import { Popover, PopoverAnchor } from "@/shared/ui/popover";
import { PickerContent } from "@/shared/ui/picker-trigger";

export type AutocompleteInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "list" | "role"
> & {
  value: string;
  /** Called with the new text, typed or picked. */
  onChange: (value: string) => void;
  /** The values offered; any other value may still be typed. */
  suggestions: readonly string[];
  /** The suggestion list's accessible name. */
  listLabel?: string;
  /** Classes for each suggestion (a host's font: the builder's names are mono). */
  itemClassName?: string;
  /** The host's palette for the list; omitted, the app tokens apply. */
  surface?: Partial<PickerSurface>;
};

export function AutocompleteInput({
  value,
  onChange,
  suggestions,
  listLabel: listLabelProp,
  itemClassName,
  surface,
  onKeyDown,
  onBlur,
  className,
  ...inputProps
}: AutocompleteInputProps) {
  const { t } = useTranslation("common");
  const listLabel = listLabelProp ?? t("autocomplete.suggestions");
  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const [open, setOpen] = React.useState(false);
  // The suggestion cmdk has selected, and whether the user moved to it: cmdk
  // always selects the first, but only an arrow key makes it the one Enter takes.
  const [highlight, setHighlight] = React.useState("");
  const [navigated, setNavigated] = React.useState(false);
  // Opened by an arrow key: every suggestion, until the next keystroke filters again.
  const [showAll, setShowAll] = React.useState(false);
  const [activeId, setActiveId] = React.useState<string>();
  const [listId, setListId] = React.useState<string>();

  const matches = React.useMemo(() => {
    const query = showAll ? "" : value.trim().toLowerCase();
    return suggestions.filter((name) => name !== value && name.toLowerCase().includes(query));
  }, [suggestions, value, showAll]);
  const shown = open && matches.length > 0;

  // The list's and the highlighted option's ids, for the field's aria-controls
  // and aria-activedescendant: cmdk assigns both, so they are read back.
  React.useLayoutEffect(() => {
    const item = shown && navigated ? listRef.current?.querySelector('[cmdk-item][data-selected="true"]') : null;
    setActiveId(item?.id || undefined);
    setListId(shown ? listRef.current?.id || undefined : undefined);
  }, [shown, navigated, highlight, matches]);

  const close = () => {
    setOpen(false);
    setNavigated(false);
  };
  const pick = (name: string) => {
    onChange(name);
    close();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (shown && navigated) return; // cmdk walks the list
      // The first arrow opens the list (all of it, when it was closed) and
      // lands on its first suggestion.
      event.preventDefault();
      const all = shown ? matches : suggestions.filter((name) => name !== value);
      setShowAll(!shown);
      setOpen(true);
      setNavigated(true);
      setHighlight(all[0] ?? "");
    } else if ((event.key === "Enter" && !(shown && navigated)) || event.key === "Home" || event.key === "End") {
      // Not for cmdk: an Enter that would take a suggestion the user never
      // moved to, and Home / End, which move the caret in the field.
      event.stopPropagation();
    }
  };

  return (
    <Command
      shouldFilter={false}
      loop
      vimBindings={false}
      value={highlight}
      onValueChange={setHighlight}
      label={listLabel}
      className="h-auto w-full overflow-visible rounded-none bg-transparent text-inherit"
    >
      <Popover open={shown} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <PopoverAnchor asChild>
          <input
            {...inputProps}
            ref={inputRef}
            value={value}
            role="combobox"
            aria-expanded={shown}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            autoComplete="off"
            onChange={(event) => {
              onChange(event.target.value);
              setOpen(true);
              setNavigated(false);
              setShowAll(false);
            }}
            onKeyDown={handleKeyDown}
            onBlur={(event) => {
              close();
              onBlur?.(event);
            }}
            className={className}
          />
        </PopoverAnchor>
        <PickerContent
          surface={surface}
          // The field keeps focus the whole time.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (event.target instanceof Node && inputRef.current?.contains(event.target)) event.preventDefault();
          }}
          className="w-[var(--radix-popover-trigger-width)] min-w-[10rem] p-1"
        >
          <CommandList ref={listRef} label={listLabel} className="max-h-56">
            {matches.map((name) => (
              <CommandItem
                key={name}
                value={name}
                onSelect={() => pick(name)}
                // Keep focus (and the caret) in the field.
                onMouseDown={(event) => event.preventDefault()}
                className={cn(
                  "cursor-pointer rounded-md text-[13px] text-picker-foreground [@media(hover:hover)]:hover:bg-picker-hover [@media(pointer:coarse)]:min-h-11",
                  "data-[selected='true']:bg-transparent data-[selected=true]:text-picker-foreground",
                  navigated && "data-[selected='true']:bg-picker-hover-strong",
                  itemClassName,
                )}
              >
                {name}
              </CommandItem>
            ))}
          </CommandList>
        </PickerContent>
      </Popover>
    </Command>
  );
}
