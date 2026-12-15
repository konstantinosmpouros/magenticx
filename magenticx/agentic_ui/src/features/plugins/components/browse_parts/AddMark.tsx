import { Check, Loader2, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";

/**
 * A Browse row's end (plan 51, v4): a quiet round + that adds the item (a
 * spinner while it does), or a ✓ once it is added.
 */
export function AddMark({
  name,
  added,
  busy,
  label,
  addedLabel,
  onAdd,
}: {
  name: string;
  added: boolean;
  busy: boolean;
  /** What + does, for its accessible name ("Add Exa", "Connect Notion"). */
  label: string;
  /** What the ✓ says, when not just "<name> added" (a server added by its URL). */
  addedLabel?: string;
  onAdd: () => void;
}) {
  const { t } = useTranslation("plugins");
  if (added) {
    return (
      <span role="img" aria-label={addedLabel ?? t("browse.nameAdded", { name })}
        title={addedLabel ?? t("browse.added")} className="grid h-8 w-8 place-items-center text-muted-foreground">
        <Check className="h-4 w-4" aria-hidden />
      </span>
    );
  }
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
