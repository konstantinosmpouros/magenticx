/**
 * Two small panes the approval summaries draw a gated call with: highlighted
 * code (a file's content, a diff) and a command about to run behind a `$`
 * prompt — the terminal tokens, dark in every theme, like the step's own
 * command panel (`ExecutePanel`). How tall they get is their caller's
 * (`ScrollClip`).
 */
import type { BundledLanguage } from "shiki";

import { CodeBlock } from "@/shared/ui/ai-elements/code-block";

export const CodePane = ({ code, language }: { code: string; language: BundledLanguage }) => (
  <div className="min-w-0 overflow-hidden rounded-md bg-muted/50 text-foreground text-xs">
    <CodeBlock className="[&_pre]:whitespace-pre-wrap [&_pre]:break-words" code={code} language={language} />
  </div>
);

export const TerminalCommand = ({ command }: { command: string }) => (
  <div className="min-w-0 overflow-hidden rounded-lg border border-border/40 bg-terminal font-mono text-xs leading-5 text-terminal-foreground">
    <pre className="m-0 flex gap-2 whitespace-pre-wrap break-words px-3 py-2.5">
      <span aria-hidden className="shrink-0 select-none text-terminal-prompt">
        $
      </span>
      <code className="min-w-0 flex-1">{command}</code>
    </pre>
  </div>
);
