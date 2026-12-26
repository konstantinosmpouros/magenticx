/** Every page as a Markdown file beside it: /docs/guide/chat.md, and /docs/index.md for the home. */
import type { APIRoute, GetStaticPaths } from 'astro';
import { getAllPages, isHome, markdownHrefOf, type Doc } from '../docs';
import strings from '../content/i18n/en.json';
import { pageAsMarkdown, pageList } from '../markdown';

export const getStaticPaths = (async () =>
  (await getAllPages()).map((doc) => ({
    params: { path: isHome(doc.id) ? 'index' : doc.id },
    props: { doc },
  }))) satisfies GetStaticPaths;

export const GET: APIRoute<{ doc: Doc }> = async ({ props, site }) => {
  let text = pageAsMarkdown(props.doc, site!);
  // On the site the home page ends in cards; here they are a list.
  if (isHome(props.doc.id)) {
    const list = await pageList(
      site!,
      (doc) => markdownHrefOf(doc.id),
      (key) => strings[key as keyof typeof strings]
    );
    text = `${text}\n${list}\n`;
  }
  return new Response(text, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
};
