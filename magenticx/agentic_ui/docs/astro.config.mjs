/**
 * The documentation site: static files under /docs, built into the agentic_ui image.
 *
 * Everything here serves one constraint: the app's Content-Security-Policy allows scripts only as
 * files of this origin. So no inline scripts, no WebAssembly (which rules out Starlight's own
 * search), no outside fonts. `scripts/verify.mjs` fails the build's output if one slips in.
 */
import { unified } from '@astrojs/markdown-remark';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import { remarkContact } from './src/contact.mjs';

export default defineConfig({
  site: 'https://agents.magenticx.com',
  base: '/docs',
  trailingSlash: 'never',
  build: { format: 'directory', inlineStylesheets: 'never' },
  vite: {
    // A script or picture is always a file of its own, never written into the page.
    build: { assetsInlineLimit: 0 },
    // Set here, or Vite looks in the parent folders and finds the app's PostCSS and Tailwind.
    css: { postcss: { plugins: [] } },
  },
  markdown: { processor: unified({ remarkPlugins: [remarkContact] }) },
  integrations: [
    starlight({
      title: 'magenticX',
      favicon: '/brand/favicon.svg',
      // One language today. A second one is a folder of its own (src/content/docs/el/…), a line
      // here and a file in src/content/i18n.
      locales: { root: { label: 'English', lang: 'en' } },
      pagefind: false,
      expressiveCode: false,
      credits: false,
      customCss: ['./src/styles/site.css'],
      routeMiddleware: './src/routeData.ts',
      tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
      head: [
        {
          tag: 'link',
          attrs: { rel: 'apple-touch-icon', href: '/docs/brand/apple-touch-icon-180.png' },
        },
      ],
      components: {
        Footer: './src/components/Footer.astro',
        Header: './src/components/Header.astro',
        PageFrame: './src/components/PageFrame.astro',
        PageSidebar: './src/components/PageSidebar.astro',
        PageTitle: './src/components/PageTitle.astro',
        Search: './src/components/Search.astro',
        Sidebar: './src/components/Sidebar.astro',
        ThemeProvider: './src/components/ThemeProvider.astro',
        ThemeSelect: './src/components/ThemeSelect.astro',
        TwoColumnContent: './src/components/TwoColumnContent.astro',
      },
    }),
  ],
});
