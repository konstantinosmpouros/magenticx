/**
 * The side-panel pattern's layout pieces ("Option A", the Profile / Settings
 * dialog's look; plan 50 §3.3): the header, the scrolling body, sections,
 * groups of rows, rows, the footer and the two-column body. Built on the
 * settings surfaces (`InfoCard`, `SoftPanel`); the controls inside rows are
 * the app's own (ChoiceSelect, ToggleSwitch, Segmented, Checkbox, `INPUT`).
 */
import type { ReactNode } from "react";
import { ArrowLeft, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { PANEL_ICON_BUTTON } from "@/shared/lib/consts/panel";
import { InfoCard, SoftPanel } from "@/shared/ui/surfaces";

/** Header: a 15px title, one short line under it, then actions and close; an optional back arrow. */
export function PanelHeader({
  title,
  subtitle,
  onBack,
  backLabel: backLabelProp,
  onClose,
  closeLabel: closeLabelProp,
  actions,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  /** A sub-view's way back (a back arrow on the left). */
  onBack?: () => void;
  backLabel?: string;
  onClose?: () => void;
  closeLabel?: string;
  /** Small buttons between the title and the close. */
  actions?: ReactNode;
  /** Under the title row: a stepper, a search field. */
  children?: ReactNode;
}) {
  const { t } = useTranslation("common");
  const backLabel = backLabelProp ?? t("actions.back");
  const closeLabel = closeLabelProp ?? t("actions.close");
  return (
    <header className="flex-shrink-0 border-b border-border/50 bg-card">
      <div className="flex items-start gap-2 px-5 pb-3.5 pt-4">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            aria-label={backLabel}
            className={cn(PANEL_ICON_BUTTON, "-ml-2")}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
          </button>
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold leading-6 tracking-tight text-foreground">
            {title}
          </div>
          {subtitle ? (
            <p className="truncate text-xs leading-relaxed text-muted-foreground">{subtitle}</p>
          ) : null}
        </div>
        {actions}
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className={cn(PANEL_ICON_BUTTON, "-mr-1.5")}
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        ) : null}
      </div>
      {children ? <div className="px-5 pb-3.5">{children}</div> : null}
    </header>
  );
}

/** The scrolling body: sections 24px apart. */
export function PanelBody({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="scrollbar-muted min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
      <div className={cn("space-y-6 px-5 pb-8 pt-5", className)}>{children}</div>
    </div>
  );
}

/** A section: the InfoCard title (+ a one-line description, + one small action on the right). */
export function PanelSection({
  label,
  description,
  action,
  children,
  className,
}: {
  label?: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <InfoCard
      title={label}
      description={description}
      headerAction={action}
      className={cn("[&>div:last-child]:mt-3", className)}
    >
      {children}
    </InfoCard>
  );
}

/** A group of rows: a SoftPanel, rows split by hairlines. */
export function Group({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <SoftPanel className={cn("divide-y divide-border/40 overflow-hidden", className)}>
      {children}
    </SoftPanel>
  );
}

/**
 * A row: title + description on the left, the control on the right. `stack`
 * (or children with a title and no `control`) puts the field full width under
 * its title, with `aside` beside the title.
 */
export function Row({
  title,
  description,
  control,
  children,
  stack,
  aside,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  stack?: boolean;
  aside?: ReactNode;
  className?: string;
}) {
  const body = control ?? children;
  if (stack || (!control && children && title)) {
    return (
      <div className={cn("space-y-2 px-4 py-3", className)}>
        {title || aside ? (
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              {title ? <p className="text-[13.5px] font-medium text-foreground">{title}</p> : null}
              {description ? (
                <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
              ) : null}
            </div>
            {aside ? <div className="flex flex-shrink-0 items-center">{aside}</div> : null}
          </div>
        ) : null}
        {body}
      </div>
    );
  }
  if (!title) return <div className={cn("px-4 py-3", className)}>{body}</div>;
  return (
    <div className={cn("flex items-center justify-between gap-4 px-4 py-3", className)}>
      <div className="min-w-0">
        <p className="text-[13.5px] font-medium text-foreground">{title}</p>
        {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">{body}</div>
    </div>
  );
}

/** The footer: actions on the right, a hairline above. */
export function PanelFooter({ children }: { children: ReactNode }) {
  return (
    <footer className="flex flex-shrink-0 items-center justify-end gap-2 border-t border-border/50 bg-card px-5 pb-4 pt-3">
      {children}
    </footer>
  );
}

/** Two scrolling columns side by side (a wide editor); one column when not `wide`. */
export function PanelColumns({
  wide,
  left,
  right,
}: {
  wide: boolean;
  left: ReactNode;
  right: ReactNode;
}) {
  if (!wide)
    return (
      <PanelBody>
        {left}
        {right}
      </PanelBody>
    );
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <div className="flex min-h-0 flex-col">
        <PanelBody>{left}</PanelBody>
      </div>
      <div className="flex min-h-0 flex-col border-l border-border/50 bg-muted/[0.12]">
        <PanelBody>{right}</PanelBody>
      </div>
    </div>
  );
}
