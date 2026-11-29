/**
 * A tab whose search (or status filter) hides every row: what happened, and
 * one action that clears it.
 */
export function NoMatch({
  label,
  actionLabel,
  onClear,
}: {
  label: string;
  actionLabel: string;
  onClear: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-[1.4rem] border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground">
      {label}
      <button
        type="button"
        onClick={onClear}
        className="rounded-full px-3 py-1.5 text-xs font-medium text-primary transition-colors focus-ring supports-[hover:hover]:hover:bg-primary/10 [@media(pointer:coarse)]:min-h-11"
      >
        {actionLabel}
      </button>
    </div>
  );
}
