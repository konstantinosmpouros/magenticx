/**
 * Who makes a skill, as the site whose icon stands for them (Anthropic's for
 * `anthropics/skills`), keyed by the source it comes from
 * (`harness/skill_registry/remote/sources.py`). The icon itself comes through
 * the bridge, as a connector's logo does.
 *
 * `sickn33` has no entry on purpose: it collects the skills of a few hundred
 * people, so no one logo would be true for them. A source with no entry, and a
 * skill the user made, show the Plugins icon.
 */
const MAKER_SITES: Record<string, string> = {
  nvidia: "nvidia.com",
  anthropic: "anthropic.com",
  ecc: "ecc.tools",
  vercel: "vercel.com",
  supabase: "supabase.com",
  cloudflare: "cloudflare.com",
  agentskills: "agentskills.io",
};

/** The skills that ship with the app name their repository, not a source id. */
const MAKER_OF_REPOSITORY: Record<string, string> = { "anthropics/skills": "anthropic" };

/** The site of a skill's maker, from its source id or its repository's name; null when nobody's logo fits. */
export const skillMakerSite = (source: string | null | undefined): string | null =>
  source ? (MAKER_SITES[MAKER_OF_REPOSITORY[source] ?? source] ?? null) : null;
