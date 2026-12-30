import * as React from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";

/** The bridge's limit (`GROUP_NAME_MAX`). */
const NAME_MAX = 60;

/**
 * A group's name typed in place of its heading, for a new group and a rename.
 * Enter saves; Escape, an empty name or a press anywhere else gives up.
 */
export function GroupNameField({
  initialName = "",
  onSave,
  onClose,
}: {
  initialName?: string;
  /** Resolves false when it was not saved: the field stays, with the name in it. */
  onSave: (name: string) => Promise<boolean> | void;
  /** `byKeyboard`: Enter or Escape closed it, so the focus should go somewhere useful. */
  onClose: (byKeyboard: boolean) => void;
}) {
  const { t } = useTranslation("chat");
  const [name, setName] = React.useState(initialName);
  const [isSaving, setIsSaving] = React.useState(false);
  const fieldRef = React.useRef<HTMLInputElement | null>(null);
  const closeRef = React.useRef(onClose);
  closeRef.current = onClose;

  React.useEffect(() => {
    // After the menu that opened it has let go of the focus.
    const raf = requestAnimationFrame(() => {
      fieldRef.current?.focus();
      fieldRef.current?.select();
    });
    const onPointerDown = (event: PointerEvent) => {
      if (!fieldRef.current?.contains(event.target as Node | null)) closeRef.current(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, []);

  const save = async () => {
    const trimmed = name.trim();
    if (isSaving) return;
    if (trimmed && trimmed !== initialName) {
      setIsSaving(true);
      const saved = await onSave(trimmed);
      if (saved === false) {
        setIsSaving(false);
        return;
      }
    }
    closeRef.current(true);
  };

  return (
    <input
      ref={fieldRef}
      type="text"
      value={name}
      maxLength={NAME_MAX}
      readOnly={isSaving}
      aria-busy={isSaving}
      aria-label={t("groups.name")}
      placeholder={t("groups.name")}
      spellCheck={false}
      onChange={(event) => setName(event.target.value)}
      onKeyDown={(event) => {
        // Enter that only accepts a composed character (Greek accents, Japanese) saves nothing.
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          void save();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
        }
      }}
      className={cn(
        "h-8 w-full min-w-0 rounded-lg border border-primary/60 bg-background px-2.5 text-[13px] font-semibold text-foreground ring-2 ring-primary/20 placeholder:font-normal placeholder:text-muted-foreground focus:outline-none focus-visible:ring-primary/40",
        isSaving && "opacity-70",
      )}
    />
  );
}
