/**
 * Replaces the menu Starlight builds from the folders with ours, built from front matter: the left
 * menu shows the tab the page is in, and "previous" and "next" stay within that tab.
 */
import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { getSections, hrefOf, isHome } from './docs';

export const onRequest = defineRouteMiddleware(async (context) => {
  const route = context.locals.starlightRoute;
  const sections = await getSections();
  const section =
    sections.find((candidate) => candidate.id === route.entry.data.section) ?? sections[0];
  if (!section) return;

  const linkTo = (id: string, label: string) => ({
    type: 'link' as const,
    label,
    href: hrefOf(id),
    isCurrent: id === route.entry.id,
    badge: undefined,
    attrs: {},
  });
  const labelOf = (page: (typeof section.pages)[number]) =>
    page.data.sidebar.label ?? page.data.title;

  route.sidebar = section.groups.map((group) => ({
    type: 'group',
    label: context.locals.t(`docs.group.${group.id}`),
    entries: group.pages.map((page) => linkTo(page.id, labelOf(page))),
    collapsed: false,
    badge: undefined,
  }));

  const links = section.pages.map((page) => linkTo(page.id, labelOf(page)));
  const index = section.pages.findIndex((page) => page.id === route.entry.id);
  route.pagination = {
    prev: index > 0 ? links[index - 1] : undefined,
    next: index >= 0 ? links[index + 1] : undefined,
  };

  route.siteTitleHref = hrefOf('index');
  if (isHome(route.entry.id) || !route.entry.data.section) route.toc = undefined;
});
