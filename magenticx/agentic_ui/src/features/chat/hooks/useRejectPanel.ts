import { useCallback, useRef, useState } from "react";

/**
 * The "Reject" step of an approval card. Reject opens a reason field in place
 * of the two buttons; Back (or Send) closes it again.
 *
 * Focus follows the panel: into the field when it opens, back onto Reject when
 * it closes — never onto Approve, where a stray Enter would approve what the
 * user had just set out to reject. Callback refs do the focusing, so it lands
 * once the element is actually mounted (the swap is animated).
 */
export function useRejectPanel() {
  const [open, setOpen] = useState(false);
  // Where focus goes once the next element mounts; null leaves it alone.
  const pendingFocus = useRef<"field" | "reject" | null>(null);

  const fieldRef = useCallback((node: HTMLTextAreaElement | null) => {
    if (node && pendingFocus.current === "field") {
      pendingFocus.current = null;
      node.focus();
      // The caret goes after a reason already typed (a revisited batch card).
      node.setSelectionRange(node.value.length, node.value.length);
    }
  }, []);

  const rejectRef = useCallback((node: HTMLButtonElement | null) => {
    if (node && pendingFocus.current === "reject") {
      pendingFocus.current = null;
      node.focus();
    }
  }, []);

  const openPanel = useCallback(() => {
    pendingFocus.current = "field";
    setOpen(true);
  }, []);

  /** `refocus`: put focus back on Reject (Back, Send); false when focus is already elsewhere. */
  const closePanel = useCallback((refocus = true) => {
    pendingFocus.current = refocus ? "reject" : null;
    setOpen(false);
  }, []);

  return { open, openPanel, closePanel, fieldRef, rejectRef };
}
