import { Loader2, Plus } from "lucide-react";

import { Button } from "@/shared/ui/button";

/**
 * The end of a Browse row (plan 51, v4): a quiet round + that adds the item,
 * a spinner while it does. Once added, the item moves to the user's own list.
 */
export function AddMark({
  busy,
  label,
  onAdd,
}: {
  busy: boolean;
  /** What + does, for its accessible name ("Add Exa", "Connect Notion"). */
  label: string;
  onAdd: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={onAdd}
      disabled={busy}
      aria-label={label}
      title={label}
      className="relative h-8 w-8 rounded-full border border-border/70 text-muted-foreground after:absolute after:-inset-1.5 after:content-[''] hover:border-border hover:text-foreground"
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />}
    </Button>
  );
}
