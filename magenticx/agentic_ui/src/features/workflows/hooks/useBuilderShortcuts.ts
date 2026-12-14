import * as React from "react";

/** What the builder's keys do (each is a no-op when it has nothing to act on). */
export type BuilderShortcutActions = {
  save: () => void;
  undo: () => void;
  redo: () => void;
  commandBar: () => void;
  addStep: () => void;
  addNote: () => void;
  selectAll: () => void;
  copy: () => void;
  paste: () => void;
  duplicate: () => void;
  rename: () => void;
  fit: () => void;
  zoom100: () => void;
  /** D: turn the picked steps off, or back on. */
  toggleOff: () => void;
  /** P: pin the picked step's last output, or unpin it. */
  togglePin: () => void;
};

const isTextTarget = (target: EventTarget | null) => {
  const element = target as HTMLElement | null;
  if (!element) return false;
  return element.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName);
};

/** Inside a dialog, a menu or a panel the canvas's plain keys do nothing (they are its own). */
const isInsideOverlay = (target: EventTarget | null) =>
  Boolean((target as HTMLElement | null)?.closest?.('[role="dialog"], [role="menu"], aside'));

/**
 * The builder's keyboard (plan 50 §3.2.1): Ctrl/Cmd+K the command bar,
 * Ctrl+S save, Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y) undo / redo, Ctrl+A select all,
 * Ctrl+C / Ctrl+V copy and paste a step, Ctrl+D duplicate, F2 rename, N add a
 * step, Shift+S add a note, D turn the picked steps off / on, P pin / unpin the picked step's output,
 * 1 fit to view, 0 zoom to 100%. Delete / Backspace and Enter are the
 * canvas's (React Flow). In a text field only Ctrl+K and Ctrl+S apply;
 * `paused` (a version previewed) leaves the draft's keys alone.
 */
export function useBuilderShortcuts(actions: BuilderShortcutActions, paused: boolean) {
  const latest = React.useRef(actions);
  latest.current = actions;
  const pausedRef = React.useRef(paused);
  pausedRef.current = paused;

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey) return;
      const run = latest.current;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && key === "k") {
        event.preventDefault();
        run.commandBar();
        return;
      }
      if (mod && key === "s") {
        event.preventDefault();
        run.save();
        return;
      }
      // In a text field the keys are the field's; under a preview the draft is out of sight.
      if (isTextTarget(event.target) || pausedRef.current) return;
      if (mod) {
        if (key === "z" && !event.shiftKey) run.undo();
        else if ((key === "z" && event.shiftKey) || key === "y") run.redo();
        else if (key === "a" && !isInsideOverlay(event.target)) run.selectAll();
        else if (key === "c") {
          run.copy();
          return;
        } else if (key === "v") run.paste();
        else if (key === "d") run.duplicate();
        else return;
        event.preventDefault();
        return;
      }
      if (isInsideOverlay(event.target)) return;
      if (event.shiftKey) {
        if (key !== "s") return;
        event.preventDefault();
        run.addNote();
        return;
      }
      if (event.key === "F2") run.rename();
      else if (key === "n") run.addStep();
      else if (key === "d") run.toggleOff();
      else if (key === "p") run.togglePin();
      else if (event.key === "1") run.fit();
      else if (event.key === "0") run.zoom100();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
