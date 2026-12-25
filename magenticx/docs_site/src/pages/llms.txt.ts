/** The site's contents for language models (llmstxt.org): every page with its Markdown address. */
import type { APIRoute } from 'astro';
import { getAllPages, isHome, markdownHrefOf } from '../docs';
import strings from '../content/i18n/en.json';
import { pageList } from '../markdown';

export const GET: APIRoute = async ({ site }) => {
  const home = (await getAllPages()).find((doc) => isHome(doc.id))!;
  const list = await pageList(
    site!,
    (doc) => markdownHrefOf(doc.id),
    (key) => strings[key as keyof typeof strings]
  );
  const full = new URL(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/llms-full.txt`, site).href;
  return new Response(
    `# ${home.data.title}\n\n> ${home.data.description}\n\nAll pages in one file: ${full}\n\n${list}\n`
  );
};
