import { defineCollection } from 'astro:content';
import { docsLoader, i18nLoader } from '@astrojs/starlight/loaders';
import { docsSchema, i18nSchema } from '@astrojs/starlight/schema';
import { z } from 'astro/zod';
import english from './content/i18n/en.json';
import { groupIds, sectionIds } from './navigation';

/** The words of our own components: the English file names them, another language may miss some. */
const ownWords = z.object(
  Object.fromEntries(
    Object.keys(english).map((key) => [key, z.string().optional()])
  ) as Record<keyof typeof english, z.ZodOptional<z.ZodString>>
);

export const collections = {
  docs: defineCollection({
    loader: docsLoader(),
    schema: docsSchema({
      extend: z.object({
        /** The tab the page belongs to. Only the "not found" page has none. */
        section: z.enum(sectionIds).optional(),
        /** The heading it stands under in the left menu. */
        group: z.enum(groupIds).optional(),
        /** Its place within the group. */
        order: z.number().default(0),
        /** A name from src/icons.ts, for its card on the home page. */
        icon: z.string().optional(),
        /** Legal pages: which text this is, shown under the title. */
        version: z.string().optional(),
        updated: z.string().optional(),
      }),
    }),
  }),
  i18n: defineCollection({
    loader: i18nLoader(),
    schema: i18nSchema({ extend: ownWords }),
  }),
};
