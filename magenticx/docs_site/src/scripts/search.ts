/**
 * The search window: opens with the button, Ctrl/Cmd+K or "/", loads the index the first time and
 * lists the best matches. Accents do not matter ("αναζητηση" finds "αναζήτηση").
 */
import MiniSearch, { type SearchResult } from 'minisearch';
import type { SearchRecord } from '../pages/search-index.json';

const MAX_RESULTS = 12;
const SNIPPET_LENGTH = 130;

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const dialog = document.querySelector<HTMLDialogElement>('[data-search]')!;
const input = dialog.querySelector('input')!;
const list = dialog.querySelector('ul')!;
const message = dialog.querySelector<HTMLElement>('[data-search-message]')!;
const openButton = document.querySelector<HTMLButtonElement>('[data-search-open]')!;

let engine: Promise<MiniSearch<SearchRecord>> | undefined;
let selected = -1;

/** The index, fetched once. A failed load is tried again at the next key press. */
function load(): Promise<MiniSearch<SearchRecord>> {
  engine ??= fetch(dialog.dataset.index!)
    .then((response) => {
      if (!response.ok) throw new Error(String(response.status));
      return response.json() as Promise<SearchRecord[]>;
    })
    .then((records) => {
      const search = new MiniSearch<SearchRecord>({
        fields: ['page', 'heading', 'text'],
        storeFields: ['url', 'page', 'heading', 'section', 'text'],
        processTerm: (term) => fold(term) || null,
        searchOptions: {
          boost: { page: 3, heading: 4 },
          prefix: true,
          fuzzy: (term) => (term.length > 4 ? 0.2 : false),
          combineWith: 'AND',
        },
      });
      search.addAll(records);
      return search;
    })
    .catch((error) => {
      engine = undefined;
      throw error;
    });
  return engine;
}

/** Appends `text` to `parent` with every matched word marked. */
function appendMarked(parent: HTMLElement, text: string, terms: string[]) {
  for (const piece of text.split(/([\p{L}\p{M}\p{N}]+)/u)) {
    const plain = fold(piece);
    const hit = plain && terms.some((term) => plain.startsWith(term));
    if (hit) parent.append(Object.assign(document.createElement('mark'), { textContent: piece }));
    else parent.append(piece);
  }
}

/** The part of the text around the first match. */
function snippetOf(text: string, terms: string[]): string {
  const plain = fold(text);
  const hits = terms.map((term) => plain.indexOf(term)).filter((index) => index >= 0);
  const first = hits.length ? Math.min(...hits) : 0;
  let start = Math.max(0, first - 40);
  if (start > 0) start = text.indexOf(' ', start) + 1;
  const end = start + SNIPPET_LENGTH;
  return (start > 0 ? '… ' : '') + text.slice(start, end).trim() + (end < text.length ? ' …' : '');
}

function select(index: number) {
  const options = [...list.querySelectorAll<HTMLElement>('[role=option]')];
  selected = options.length ? (index + options.length) % options.length : -1;
  options.forEach((option, at) => option.setAttribute('aria-selected', String(at === selected)));
  const current = options[selected];
  if (current) input.setAttribute('aria-activedescendant', current.id);
  else input.removeAttribute('aria-activedescendant');
  current?.scrollIntoView({ block: 'nearest' });
}

function show(results: SearchResult[], text: string) {
  message.textContent = results.length ? '' : text;
  message.hidden = results.length > 0;
  input.setAttribute('aria-expanded', String(results.length > 0));
  list.replaceChildren(
    ...results.map((result, index) => {
      const terms = [...result.queryTerms, ...result.terms];
      const option = document.createElement('li');
      option.id = `search-result-${index}`;
      option.setAttribute('role', 'option');
      const link = document.createElement('a');
      link.href = result.url;
      link.tabIndex = -1;
      const title = Object.assign(document.createElement('span'), { className: 'result-title' });
      appendMarked(title, result.heading || result.page, terms);
      const place = Object.assign(document.createElement('span'), { className: 'result-place' });
      place.textContent = [result.section, result.heading && result.page].filter(Boolean).join(' › ');
      const line = Object.assign(document.createElement('span'), { className: 'result-line' });
      appendMarked(line, snippetOf(result.text, terms), terms);
      link.append(place, title, line);
      link.addEventListener('click', () => dialog.close());
      option.append(link);
      option.addEventListener('pointermove', () => index !== selected && select(index));
      return option;
    })
  );
  select(results.length ? 0 : -1);
}

async function update() {
  const query = input.value.trim();
  if (!query) return show([], dialog.dataset.hint!);
  try {
    const search = await load();
    // Another key was pressed while the index was loading.
    if (query !== input.value.trim()) return;
    show(
      search.search(query).slice(0, MAX_RESULTS),
      dialog.dataset.none!.replace('QUERY', query)
    );
  } catch {
    show([], dialog.dataset.failed!);
  }
}

function open() {
  if (dialog.open) return;
  dialog.showModal();
  input.select();
  load().catch(() => {});
  void update();
}

openButton.addEventListener('click', open);
dialog.querySelector('[data-search-close]')!.addEventListener('click', () => dialog.close());
// A press on the dark area around the window.
dialog.addEventListener('click', (event) => {
  if (event.target === dialog) dialog.close();
});
input.addEventListener('input', update);
input.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown') select(selected + 1);
  else if (event.key === 'ArrowUp') select(selected - 1);
  else if (event.key === 'Enter' && !event.isComposing) {
    list.querySelector<HTMLAnchorElement>('[aria-selected=true] a')?.click();
  } else return;
  event.preventDefault();
});

document.addEventListener('keydown', (event) => {
  const typing =
    event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable]');
  const shortcut = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
  if (shortcut || (event.key === '/' && !typing)) {
    event.preventDefault();
    open();
  }
});

if (/Mac|iPhone|iPad/.test(navigator.platform)) {
  for (const keys of document.querySelectorAll('[data-search-keys]')) keys.textContent = '⌘ K';
}
