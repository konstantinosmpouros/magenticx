/**
 * Checks the built site (dist/): every link and heading it points to exists, nothing breaks the
 * site's Content-Security-Policy, and every page has its machine-readable twin. Exits 1 with the
 * list of what is wrong.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const BASE = '/docs';
/**
 * Addresses that buttons in the web and mobile apps, and the app stores, point to. They must not
 * change: renaming a page or a heading listed here breaks a button somewhere else.
 */
const STABLE = [
  '/docs',
  '/docs/guide/get-started',
  '/docs/guide/overview',
  '/docs/guide/overview#keyboard-shortcuts',
  '/docs/guide/chat',
  '/docs/guide/chat#private-chat',
  '/docs/guide/chat#share',
  '/docs/guide/agents',
  '/docs/guide/voice',
  '/docs/guide/approvals',
  '/docs/guide/approvals#the-four-modes',
  '/docs/guide/providers',
  '/docs/guide/providers#connect-a-provider',
  '/docs/mobile',
  '/docs/legal',
  '/docs/legal#contact',
  '/docs/legal/privacy',
  '/docs/legal/privacy#the-mobile-app',
  '/docs/legal/terms',
  '/docs/legal/cookies',
  '/docs/legal/delete-account',
  '/docs/legal/delete-account#steps',
  '/docs/legal/data-and-retention',
  '/docs/legal/data-and-retention#get-a-copy-of-your-data',
  '/docs/guide/concepts',
  '/docs/guide/files',
  '/docs/guide/search',
  '/docs/guide/canvas',
  '/docs/guide/research',
  '/docs/guide/sharing',
  '/docs/guide/plugins',
  '/docs/guide/mcp-servers',
  '/docs/guide/skills',
  '/docs/guide/connectors',
  '/docs/guide/schedules',
  '/docs/guide/workflows',
  '/docs/guide/memory',
  '/docs/guide/settings',
  '/docs/guide/security',
  '/docs/guide/usage',
  '/docs/guide/problems',
  '/docs/examples',
  '/docs/reference',
  '/docs/reference/commands',
  '/docs/reference/shortcuts',
  '/docs/reference/glossary',
  '/docs/mobile/conversations',
  '/docs/mobile/voice',
  '/docs/mobile/approvals',
  '/docs/mobile/settings',
  '/docs/legal/ai-providers',
  '/docs/legal/voice-and-audio',
  '/docs/legal/security',
  '/docs/legal/your-rights',
];
const problems = [];

const files = fs
  .readdirSync(DIST, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) =>
    path.relative(DIST, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/')
  );
const pages = files.filter((file) => file.endsWith('.html'));
const read = (file) => fs.readFileSync(path.join(DIST, file), 'utf8');
const html = new Map(pages.map((page) => [page, read(page)]));
const idsOf = (page) => new Set([...html.get(page).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

/** The file nginx serves for an address under /docs, or undefined. */
function fileFor(address) {
  const name = decodeURI(address).slice(BASE.length).replace(/^\//, '');
  return [name, name ? `${name}/index.html` : 'index.html'].find((file) => files.includes(file));
}

for (const [page, text] of html) {
  const report = (what) => problems.push(`${page}: ${what}`);

  for (const [, tag, attributes] of text.matchAll(/<(a|link|script|img|source)\b([^>]*)>/g)) {
    const address = attributes.match(/\s(?:href|src)="([^"]*)"/)?.[1]?.replaceAll('&amp;', '&');
    if (tag === 'script' && !address) report('a script written into the page');
    if (!address) continue;
    if (/^(https?:)?\/\//.test(address)) {
      const isCanonical = tag === 'link' && /rel="(canonical|alternate)"/.test(attributes);
      if (tag !== 'a' && !isCanonical) report(`loads from another host: ${address}`);
      continue;
    }
    if (/^(mailto:|data:)/.test(address) || address === '/') continue;
    const [target, hash] = address.split('#');
    const file = target ? target.startsWith(BASE) && fileFor(target) : page;
    if (!file) report(`broken link: ${address}`);
    else if (hash && !idsOf(file).has(decodeURIComponent(hash)))
      report(`no such heading: ${address}`);
  }
  if (/\son[a-z]+="/.test(text)) report('an event handler written into the page');
  if (/CONTACT_EMAIL/.test(text)) report('the contact address was not filled in');
  if (!/<meta name="description"/.test(text)) report('no description');

  if (page !== '404.html') {
    const twin = page === 'index.html' ? 'index.md' : page.replace(/\/index\.html$/, '.md');
    if (!files.includes(twin)) report(`no Markdown file ${twin}`);
  }
}

for (const file of files.filter((name) => /\.(md|txt)$/.test(name))) {
  const text = read(file);
  if (/^:::/m.test(text) || /CONTACT_EMAIL/.test(text))
    problems.push(`${file}: site markup left in the plain text`);
  // The name is always written magenticX (an address or the package id com.magenticx.app is not the name).
  const names = text.replace(/https?:\S+|[\w.]*magenticx\.com|com\.magenticx\.\w+/g, '').match(/magenticx/gi) ?? [];
  if (names.some((name) => name !== 'magenticX')) problems.push(`${file}: the name is magenticX`);
  if (/\p{Extended_Pictographic}/u.test(text)) problems.push(`${file}: emoji`);
}
for (const file of files.filter((name) => /\.css$/.test(name))) {
  if (/url\(\s*["']?(https?:)?\/\//.test(read(file))) problems.push(`${file}: loads from a host`);
}
for (const address of STABLE) {
  const [target, hash] = address.split('#');
  const file = fileFor(target);
  if (!file || (hash && !idsOf(file).has(hash))) problems.push(`a fixed address is gone: ${address}`);
}
for (const file of ['404.html', 'llms.txt', 'llms-full.txt', 'search-index.json']) {
  if (!files.includes(file)) problems.push(`missing ${file}`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} problem(s) in ${pages.length} pages`);
  process.exit(1);
}
console.log(`${pages.length} pages: links, headings, policy and plain text are in order`);
