import { skillMakerSite } from "@/features/plugins/lib/skillMakers";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { PluginsIcon } from "@/shared/ui/plugins-icon";

/**
 * A skill's tile: the logo of who makes it, drawn as a connector's is, else
 * (made by the user, a maker without a logo, or one that did not load) the
 * Plugins icon.
 */
export function SkillTile({
  source,
  size = "lg",
}: {
  /** The source id, or the repository of one that ships with the app. */
  source?: string | null;
  size?: "lg" | "xl";
}) {
  return (
    <McpServerTile
      host={skillMakerSite(source)}
      name=""
      size={size}
      fallback={<PluginsIcon className={size === "xl" ? "h-7 w-7" : "h-5 w-5"} />}
    />
  );
}
