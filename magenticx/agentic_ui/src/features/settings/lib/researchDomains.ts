/**
 * Settings → Research's domain field (plan 06): what the user typed, as the
 * hostname the bridge will store — or why it is not one. The bridge
 * normalises and validates again (IDNA, a 422 for a bad one); this check
 * only spares a round trip and says what is wrong where it was typed.
 */
import { RESEARCH_DOMAIN_LIST_MAX, RESEARCH_DOMAIN_MAX } from "@/shared/lib/schemas";

export type DomainCheck =
  | { ok: true; domain: string }
  | { ok: false; reason: "invalid" | "duplicate" | "full" };

// Labels of letters (any script), digits and inner hyphens; a dot between; at least two labels.
const LABEL = String.raw`[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?`;
const HOSTNAME = new RegExp(`^(?:${LABEL}\\.)+${LABEL}$`, "u");

/**
 * "https://www.Example.com/path" → "example.com": scheme, credentials, port,
 * path and a leading `www.` dropped, lower-cased, a trailing dot removed.
 */
export function normaliseDomain(input: string): string {
  let host = input.trim().toLowerCase();
  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  host = host.replace(/^[^@/]*@/, "");
  host = host.split(/[/?#]/, 1)[0] ?? "";
  host = host.replace(/:\d+$/, "").replace(/\.$/, "");
  return host.startsWith("www.") ? host.slice(4) : host;
}

/** Whether `input` can join `list`: a hostname, not already there, and room left. */
export function checkDomain(input: string, list: readonly string[]): DomainCheck {
  const domain = normaliseDomain(input);
  if (!domain || domain.length > RESEARCH_DOMAIN_MAX || !HOSTNAME.test(domain)) return { ok: false, reason: "invalid" };
  if (list.includes(domain)) return { ok: false, reason: "duplicate" };
  if (list.length >= RESEARCH_DOMAIN_LIST_MAX) return { ok: false, reason: "full" };
  return { ok: true, domain };
}
