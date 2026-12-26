/** What the search window looks through: one record for each page and each heading in it. */
import type { APIRoute } from 'astro';
import { render } from 'astro:content';
import { getSections, hrefOf } from '../docs';
import { plainBody } from '../markdown';
import strings from '../content/i18n/en.json';

/** A piece of a page, as src/scripts/search.ts reads it. */
export interface SearchRecord {
  id: number;
  url: string;
  page: string;
  heading: string;
  section: string;
  text: string;
}

/** Markdown to the words a reader sees. */
const words = (markdown: string) =>
  markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-*>]|\d+\.|\|[\s:|-]+\|$)\s*/gm, '')
    .replace(/[*`]/g, '')
    .replace(/[_|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Hides the `##` lines of a code example, which are text and not headings of the page. */
const maskCode = (markdown: string) =>
  markdown.replace(/^( *)```[\s\S]*?^\1```$/gm, (block) => block.replace(/^#/gm, ' #'));

export const GET: APIRoute = async () => {
  const records: SearchRecord[] = [];
  for (const section of await getSections()) {
    for (const doc of section.pages) {
      const headings = (await render(doc)).headings.filter((heading) => heading.depth <= 3);
      const [intro = '', ...parts] = maskCode(plainBody(doc)).split(/^#{2,3} .+$/m);
      if (parts.length !== headings.length) {
        throw new Error(`${doc.id}: ${parts.length} parts for ${headings.length} headings`);
      }
      const add = (heading: string, slug: string, text: string) =>
        records.push({
          id: records.length,
          url: hrefOf(doc.id) + (slug && `#${slug}`),
          page: doc.data.title,
          heading,
          section: strings[`docs.section.${section.id}`],
          text: words(text),
        });
      add('', '', `${doc.data.description ?? ''} ${intro}`);
      headings.forEach((heading, index) => add(heading.text, heading.slug, parts[index]!));
    }
  }
  return new Response(JSON.stringify(records), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
