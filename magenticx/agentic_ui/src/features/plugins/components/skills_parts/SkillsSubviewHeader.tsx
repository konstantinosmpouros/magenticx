import { ArrowLeft } from "lucide-react";

/**
 * The heading of one of the Skills tab's inner pages (the catalogue, the
 * builder): a way back to your skills and the page's name. The page header
 * stays put above it, so the inner page names itself.
 */
export default function SkillsSubviewHeader({
  title,
  onBack,
}: {
  title: string;
  onBack: () => void;
}) {
  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={onBack}
        className="-ml-1.5 inline-flex min-h-8 items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring [@media(pointer:coarse)]:min-h-11"
      >
        <ArrowLeft size={13} aria-hidden />
        Skills
      </button>
      <h2 className="text-base font-semibold tracking-tight text-foreground">{title}</h2>
    </div>
  );
}
