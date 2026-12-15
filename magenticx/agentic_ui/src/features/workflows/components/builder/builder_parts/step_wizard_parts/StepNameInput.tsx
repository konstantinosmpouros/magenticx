import * as React from "react";

import { fieldDomId, slugFromLabel } from "@/features/workflows/lib/builder/ids";
import { useTranslation } from "react-i18next";

/**
 * The step's name in the wizard's header, edited in place and sized to its
 * text. The id is never typed: it follows the name when the name is
 * committed (blur, Enter) and changed, through the same rename that moves
 * edges and references (`onRename`).
 */
export function StepNameInput({
  nodeId,
  kind,
  label,
  placeholder,
  taken,
  invalid,
  onLabel,
  onRename,
}: {
  nodeId: string;
  kind: string;
  label: string;
  /** Shown while the name is empty (the kind's name). */
  placeholder: string;
  /** The other steps' ids. */
  taken: ReadonlySet<string>;
  invalid: boolean;
  onLabel: (label: string) => void;
  onRename: (to: string) => void;
}) {
  const { t } = useTranslation("workflows");
  // The name as it was when the field took focus: the id follows only a name that changed.
  const atFocus = React.useRef<string | null>(null);
  const commit = () => {
    const before = atFocus.current;
    atFocus.current = null;
    if (before === null || before === label) return;
    const derived = slugFromLabel(label, kind, taken);
    if (derived !== nodeId) onRename(derived);
  };
  return (
    <input
      id={fieldDomId(nodeId, "label")}
      aria-label={t("stepWizard.name")}
      value={label}
      placeholder={placeholder}
      maxLength={120}
      size={Math.max(6, (label || placeholder).length + 1)}
      onChange={(event) => onLabel(event.target.value)}
      onFocus={() => {
        atFocus.current = label;
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
          event.currentTarget.blur();
        }
      }}
      aria-invalid={invalid || undefined}
      className="-ml-1.5 h-7 min-w-0 max-w-full rounded-md bg-transparent px-1.5 text-[15px] font-semibold tracking-tight text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 hover:bg-[hsl(var(--hover-surface))] focus:bg-[hsl(var(--hover-surface))] focus-visible:ring-2 focus-visible:ring-primary/25 aria-[invalid=true]:ring-2 aria-[invalid=true]:ring-destructive/40"
    />
  );
}
