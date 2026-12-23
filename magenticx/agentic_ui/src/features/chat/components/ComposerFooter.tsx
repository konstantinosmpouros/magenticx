import type { ReactNode } from "react";

type ComposerFooterProps = {
  /** At its left: who answers. */
  agent: ReactNode;
  /** At its right, in order: the approval mode, then the context gauge. */
  controls: ReactNode;
};

/**
 * The row of quiet controls under the composer's card: the agent picker at the
 * left, the approval mode and the context gauge at the right. Inside a
 * conversation it is the last row of the chat (the disclaimer belongs to the
 * new chat, ChatView); a long agent name is cut short before it reaches the
 * controls, and the words give way to icons in a narrow chat
 * (styles/composer.css § Footer).
 */
export function ComposerFooter({ agent, controls }: ComposerFooterProps) {
  return (
    <div className="composer-footer" data-testid="composer-footer">
      <div className="composer-footer-row">
        <div className="flex min-w-0 items-center gap-1">{agent}</div>
        <div className="flex min-w-0 items-center justify-end gap-0.5">{controls}</div>
      </div>
    </div>
  );
}
