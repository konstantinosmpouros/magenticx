/** The whole documentation as one Markdown text, in reading order. */
import type { APIRoute } from 'astro';
import { getAllPages } from '../docs';
import { pageAsMarkdown } from '../markdown';

export const GET: APIRoute = async ({ site }) =>
  new Response((await getAllPages()).map((doc) => pageAsMarkdown(doc, site!)).join('\n---\n\n'));
