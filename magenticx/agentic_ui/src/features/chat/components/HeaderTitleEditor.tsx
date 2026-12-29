import { useEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Loader } from "@/shared/ui/shadcn-io/loader";

type HeaderTitleEditorProps = {
  title: string;
  onSubmit: (title: string) => Promise<void> | void;
  /** Leaves the field: renamed, or given up. */
  onClose: () => void;
};

/**
 * The conversation's title in the chat header while it is renamed. The same
 * keys as renaming in the sidebar, so the two feel like one: Enter saves,
 * Escape or a press outside gives up.
 */
export function HeaderTitleEditor({ title, onSubmit, onClose }: HeaderTitleEditorProps) {
  const { t } = useTranslation("chat");
  const [draft, setDraft] = useState(title);
  const [saving, setSaving] = useState(false);
  const boxRef = useRef<HTMLFormElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && boxRef.current?.contains(event.target)) return;
      onClose();
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [onClose]);

  const submit = async () => {
    const next = draft.trim();
    if (saving || !next) return;
    if (next !== title) {
      setSaving(true);
      await onSubmit(next);
    }
    onClose();
  };

  return (
    <form
      ref={boxRef}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="flex h-10 min-w-0 max-w-md flex-1 items-center gap-2 rounded-xl border border-border/60 bg-background pl-2.5 pr-1.5"
    >
      <input
        ref={inputRef}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
        aria-label={t("conversationRow.renamePlaceholder")}
        placeholder={t("conversationRow.renamePlaceholder")}
        spellCheck={false}
        // 16px on a phone: a smaller field makes iOS zoom the page in.
        className="min-w-0 flex-1 bg-transparent text-base font-medium text-foreground placeholder:text-muted-foreground focus:outline-none md:text-sm"
      />
      <button
        type="submit"
        aria-label={t("conversationRow.confirmRename")}
        disabled={!draft.trim() || saving}
        className="grid size-7 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition hover:opacity-90 focus-ring disabled:cursor-not-allowed disabled:opacity-50"
      >
        {saving ? (
          <Loader size={14} className="text-primary-foreground" />
        ) : (
          <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        )}
      </button>
    </form>
  );
}
