import { CheckIcon, CopyIcon, DownloadIcon } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import { copyTableRows, downloadTableCsv, tableRows } from "@/shared/lib/table-export";
import { cn } from "@/shared/lib/utils";

const COPIED_RESET_MS = 2000;

// Taller to the finger than to the eye, where they always show.
const ACTION_CLASS =
  "relative flex h-5 w-6 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-ring [@media(hover:none)]:w-8 [@media(hover:none)]:before:absolute [@media(hover:none)]:before:-inset-y-2.5 [@media(hover:none)]:before:inset-x-0";

type TableProps = ComponentProps<"table"> & { node?: unknown };

/**
 * A Markdown table in an answer, in a card frame, with copy and CSV buttons.
 *
 * Replaces Streamdown's own table (the `table` component override swaps out its
 * wrapper and buttons too), whose copy puts Markdown source on the clipboard and
 * whose CSV has no BOM, so Excel opens Greek as mojibake. Here copy puts HTML +
 * TSV on the clipboard (a grid in Word, Outlook and Excel) and the CSV carries
 * a BOM. The rows are read from the rendered table at click time, so a table
 * still streaming in is copied as far as it has arrived.
 *
 * The buttons sit on the card's top border, at the right, outside what scrolls:
 * always in reach, with no line of their own. Half of their 22px is above the
 * border, inside the table's 16px margin, and half below it, inside the header
 * cells' 11.2px padding (`styles/markdown.css`), so they lie on neither the text
 * above nor a column's name. Keep those three together. With a mouse they show
 * while it is over the table (or with the keyboard on them); a touch screen
 * always shows them.
 */
export function MarkdownTable({ children, className, node: _node, ...props }: TableProps) {
  const { t } = useTranslation("common");
  const tableRef = useRef<HTMLTableElement>(null);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const rows = () => (tableRef.current ? tableRows(tableRef.current) : []);

  const handleCopy = () => {
    void copyTableRows(rows()).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_RESET_MS);
    });
  };

  const handleDownload = () => {
    const current = rows();
    if (current.length > 0) downloadTableCsv(current);
  };

  const copyLabel = copied ? t("table.copied") : t("table.copy");
  return (
    <div className="group/table relative my-4" data-streamdown="table-wrapper">
      <div className="overflow-x-auto rounded-xl border border-border/70 bg-card/40 shadow-sm">
        <table
          ref={tableRef}
          className={cn("w-full border-collapse", className)}
          data-streamdown="table"
          {...props}
        >
          {children}
        </table>
      </div>
      <div
        className={cn(
          "absolute right-4 top-0 flex h-[22px] -translate-y-1/2 items-center rounded-full border border-border bg-background px-0.5 shadow-sm transition-opacity duration-150",
          "[@media(hover:hover)]:opacity-0 group-hover/table:opacity-100 group-focus-within/table:opacity-100",
        )}
      >
        <button
          type="button"
          className={ACTION_CLASS}
          onClick={handleCopy}
          title={copyLabel}
          aria-label={copyLabel}
        >
          {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
        </button>
        <button
          type="button"
          className={ACTION_CLASS}
          onClick={handleDownload}
          title={t("table.download")}
          aria-label={t("table.download")}
        >
          <DownloadIcon size={12} />
        </button>
      </div>
    </div>
  );
}
