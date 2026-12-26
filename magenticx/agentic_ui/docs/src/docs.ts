/**
 * The pages of the site in reading order, taken from their front matter. The menu, the home page,
 * the search index and the machine-readable files are all made from this one list.
 */
import { getCollection, type CollectionEntry } from 'astro:content';
import { sections, type GroupId, type SectionId } from './navigation';

export type Doc = CollectionEntry<'docs'>;

export interface DocGroup {
  id: GroupId;
  pages: Doc[];
}

export interface DocSection {
  id: SectionId;
  groups: DocGroup[];
  pages: Doc[];
}

/** The id Starlight gives src/content/docs/index.md. */
const HOME_ID = 'index';

export const isHome = (id: string) => id === HOME_ID || id === '';

const base = import.meta.env.BASE_URL.replace(/\/$/, '');

/** A page's address on this origin, e.g. /docs/guide/chat. */
export const hrefOf = (id: string) => (isHome(id) ? base : `${base}/${id}`);

/** The address of a page's plain Markdown, e.g. /docs/guide/chat.md. */
export const markdownHrefOf = (id: string) => `${base}/${isHome(id) ? 'index' : id}.md`;

const byPlace = (a: Doc, b: Doc) =>
  a.data.order - b.data.order || a.data.title.localeCompare(b.data.title);

/** Every tab that has pages, with its groups and their pages. The home page is in none of them. */
export async function getSections(): Promise<DocSection[]> {
  const docs = (await getCollection('docs')).filter((doc) => !isHome(doc.id) && doc.data.section);
  return sections
    .map((section) => {
      const groups = section.groups
        .map((id: GroupId) => ({
          id,
          pages: docs
            .filter((doc) => doc.data.section === section.id && doc.data.group === id)
            .sort(byPlace),
        }))
        .filter((group) => group.pages.length > 0);
      return { id: section.id, groups, pages: groups.flatMap((group) => group.pages) };
    })
    .filter((section) => section.pages.length > 0);
}

/** The home page and then every other page, in the order of the menu. */
export async function getAllPages(): Promise<Doc[]> {
  const home = (await getCollection('docs')).filter((doc) => isHome(doc.id));
  return [...home, ...(await getSections()).flatMap((section) => section.pages)];
}
