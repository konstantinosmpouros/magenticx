import { useId } from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";
import { cn } from "@/shared/lib/utils";
import type { McpJsonCheck } from "@/shared/lib/types";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";

/**
 * Edit JSON (plan 46 §4.5): the file as plain text, with a JSON check as you
 * type ("Line 3, column 5: …") and Review changes, which asks the bridge what
 * the edit would do. A snippet from any client pastes in as it is — the
 * bridge reads the other clients' spellings — and a key pasted inside it is
 * moved into the encrypted store on Apply, never shown back.
 *
 * A plain textarea: the editor needs nothing a code editor would add here,
 * and keeping it native keeps paste, undo and the phone keyboard as they are.
 */
export function McpJsonEditor({
  draft,
  check,
  reviewing,
  reviewError,
  onChange,
  onReview,
  onCancel,
}: {
  draft: string;
  check: McpJsonCheck | null;
  reviewing: boolean;
  reviewError: string | null;
  onChange: (text: string) => void;
  onReview: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const statusId = useId();
  const hintId = useId();
  const invalid = check !== null && !check.ok;

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label htmlFor={id} className="block text-sm font-semibold text-foreground">
          mcp.json
        </label>
        <p id={hintId} className="text-[12.5px] leading-snug text-muted-foreground">
          Paste a snippet from any client (Claude Code, Cursor, VS Code…). Write keys as{" "}
          <code className="font-mono text-foreground">{"${VARIABLE}"}</code>; a key pasted as text is
          moved into your encrypted store when you apply.
        </p>
      </div>
      <Textarea
        id={id}
        value={draft}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={invalid || undefined}
        aria-describedby={`${hintId} ${statusId}`}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        data-gramm="false"
        rows={18}
        className={cn(
          "min-h-[18rem] resize-y rounded-2xl bg-card font-mono text-xs leading-[1.6] scrollbar-muted",
          invalid && "border-destructive/60",
        )}
      />
      <p
        id={statusId}
        aria-live="polite"
        className={cn("flex items-start gap-1.5 text-[12.5px]", invalid ? "text-destructive" : "text-muted-foreground")}
      >
        {check === null ? null : check.ok ? (
          <>
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden />
            Valid JSON
          </>
        ) : (
          <>
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>
              {check.line !== null
                ? `Line ${check.line}${check.column !== null ? `, column ${check.column}` : ""}: `
                : ""}
              {check.message}
            </span>
          </>
        )}
      </p>
      {reviewError ? (
        <p role="alert" className="text-[12.5px] text-destructive">
          {reviewError}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} className={cn(PILL_BUTTON, TOUCH_HIT, "font-medium")}>
          Cancel
        </Button>
        <Button
          type="button"
          onClick={onReview}
          disabled={!check?.ok || reviewing}
          aria-busy={reviewing || undefined}
          className={cn(PILL_BUTTON, TOUCH_HIT)}
        >
          {reviewing ? <Loader2 className="animate-spin" aria-hidden /> : null}
          Review changes
        </Button>
      </div>
    </div>
  );
}
