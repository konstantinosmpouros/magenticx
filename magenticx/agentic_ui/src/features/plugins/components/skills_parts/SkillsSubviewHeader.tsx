import { ArrowLeft } from "lucide-react";

/**
 * The heading of one of the Skills tab's inner pages (Platform, catalogue, your
 * skills, the builder): a way back to the hub, the page's name and what it is
 * for. In Settings the panel's own header played this part; on the Plugins
 * page the page header stays put, so the inner page names itself.
 */
export default function SkillsSubviewHeader({
  title,
  description,
  onBack,
}: {
  title: string;
  description: string;
  onBack: () => void;
}) {
  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={onBack}
        className="-ml-1.5 inline-flex min-h-8 items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 [@media(pointer:coarse)]:min-h-11"
      >
        <ArrowLeft size={13} aria-hidden />
        Skills
      </button>
      <h2 className="text-lg font-semibold tracking-tight text-foreground">{title}</h2>
      <p className="max-w-2xl text-sm text-muted-foreground">{description}</p>
    </div>
  );
}
