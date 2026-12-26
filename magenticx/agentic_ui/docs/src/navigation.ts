/**
 * The tabs and the groups of the left menu, in the order they are shown. A page places itself with
 * its front matter (`section`, `group`, `order`); a tab or group without pages does not appear.
 * Their names are in src/content/i18n/<language>.json, under `docs.section.*` and `docs.group.*`.
 */
export const sections = [
  {
    id: 'guide',
    groups: ['start', 'conversations', 'agents', 'plugins', 'automations', 'account'],
  },
  { id: 'examples', groups: ['tutorials'] },
  { id: 'reference', groups: ['lookup'] },
  { id: 'mobile', groups: ['app'] },
  { id: 'legal', groups: ['documents', 'data'] },
] as const;

export type SectionId = (typeof sections)[number]['id'];
export type GroupId = (typeof sections)[number]['groups'][number];

export const sectionIds = sections.map((section) => section.id) as [SectionId, ...SectionId[]];
export const groupIds = sections.flatMap((section) => [...section.groups]) as [
  GroupId,
  ...GroupId[],
];
