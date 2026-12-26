/**
 * A page as plain Markdown, for people who copy it and for programs that read it: the same text
 * without what only the site understands (callout markers, addresses without a host).
 */
import { withContact } from './contact.mjs';
import { getSections, hrefOf, type Doc } from './docs';

const CALLOUT = /^:::(\w+)(?:\[([^\]]*)\])?\n([\s\S]*?)\n:::$/gm;
const CALLOUT_NAMES: Record<string, string> = {
  note: 'Note',
  tip: 'Tip',
  caution: 'Caution',
  danger: 'Warning',
};

/** The page's text without its front matter, with callouts as quotes. */
export function plainBody(doc: Doc): string {
  return withContact(doc.body ?? '')
    .replaceAll('\r\n', '\n')
    .replace(CALLOUT, (_, kind: string, title: string | undefined, text: string) =>
      `**${title ?? CALLOUT_NAMES[kind] ?? kind}.** ${text}`
        .split('\n')
        .map((line) => `> ${line}`.trimEnd())
        .join('\n')
    )
    .trim();
}

/** One page as a Markdown file: title, description, address, text. */
export function pageAsMarkdown(doc: Doc, site: URL): string {
  const { title, description, version, updated } = doc.data;
  const edition = [version && `Version ${version}`, updated && `updated ${updated}`]
    .filter(Boolean)
    .join(', ');
  const head = [`# ${title}`, description && `> ${description}`, `Source: ${addressOf(doc, site)}`]
    .concat(edition ? [`${edition}.`] : [])
    .filter(Boolean);
  const body = plainBody(doc).replace(/\]\(\/docs/g, `](${new URL('/docs', site).href}`);
  return `${[...head, body].join('\n\n')}\n`;
}

/** The page's full address, for a file that is read away from the site. */
export const addressOf = (doc: Doc, site: URL) => new URL(hrefOf(doc.id), site).href;

/** The list of every page under its tab, as Markdown links. */
export async function pageList(
  site: URL,
  linkOf: (doc: Doc) => string,
  nameOf: (key: string) => string
): Promise<string> {
  return (await getSections())
    .map((section) => {
      const lines = section.pages.map(
        (doc) => `- [${doc.data.title}](${new URL(linkOf(doc), site).href}): ${doc.data.description}`
      );
      return `## ${nameOf(`docs.section.${section.id}`)}\n\n${lines.join('\n')}`;
    })
    .join('\n\n');
}
