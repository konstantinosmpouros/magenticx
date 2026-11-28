import { cn } from "@/shared/lib/utils";
import { NA } from "@/shared/lib/consts";
import type { InfoRow } from "@/shared/lib/types";
import { InfoCard, SoftPanel, ToggleSwitch } from "@/shared/ui/surfaces";

export const InfoRowsCard = ({
  eyebrow,
  title,
  description,
  rows,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  rows: InfoRow[];
}) => (
  <InfoCard eyebrow={eyebrow} title={title} description={description}>
    <SoftPanel className="max-w-full divide-y divide-border/40 overflow-hidden">
      {rows.map((row) => (
        <div
          key={row.label}
          className="grid min-w-0 gap-2 px-5 py-4 max-[420px]:px-4 md:grid-cols-[minmax(0,10rem),1fr]"
        >
          <div className="text-[0.68rem] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            {row.label}
          </div>
          <div className="min-w-0">
            <p
              className={cn(
                "break-words text-sm font-medium text-foreground [overflow-wrap:anywhere]",
                row.value === NA && "text-muted-foreground",
              )}
            >
              {row.value}
            </p>
            {row.hint ? <p className="mt-1 text-xs text-muted-foreground">{row.hint}</p> : null}
          </div>
        </div>
      ))}
    </SoftPanel>
  </InfoCard>
);

export const MetricCard = ({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint: string;
}) => (
  <SoftPanel className="px-4 py-3">
    <p className="text-[0.65rem] font-semibold uppercase tracking-[0.22em] text-muted-foreground">
      {label}
    </p>
    <p className="mt-2 text-xl font-semibold tracking-tight text-foreground">{value}</p>
    <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
  </SoftPanel>
);

// A titled settings row with a trailing toggle — one preference per row inside
// a SoftPanel stack.
export const PrefToggleRow = ({
  title,
  description,
  checked,
  disabled = false,
  onToggle,
}: {
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onToggle?: () => void;
}) => (
  <div className="px-5 py-4">
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-foreground">{title}</p>
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <ToggleSwitch checked={checked} disabled={disabled} onToggle={onToggle} label={title} />
      </div>
    </div>
  </div>
);
