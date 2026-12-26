# Documentation

The public documentation of magenticX, at `/docs` on the app's own address: how to use the app, the mobile app, and the legal pages. Anyone can open it, signed in or not.

It is a set of static files, built with [Astro Starlight](https://starlight.astro.build) and copied into the `agentic_ui` image, whose nginx serves them. There is no service of its own.

## Commands

Node 22.23 or newer.

| Command | What it does |
| --- | --- |
| `npm ci` | Installs what the lock file names |
| `npm run dev` | Shows the site at `localhost:8090/docs` while you write |
| `npm run build` | Checks the types and writes the site to `dist/` |
| `npm run verify` | Checks every link, the fixed addresses and the security policy in `dist/` |
| `npm run preview` | Serves `dist/` as nginx does, with the real security headers |

## Add or change a page

A page is one Markdown file in `src/content/docs/`. Its front matter puts it in the menu:

```yaml
---
title: Approvals
description: One sentence. It is shown under the title and in llms.txt.
section: guide          # the tab: guide, examples, reference, mobile or legal
group: agents           # the heading in the left menu
order: 2                # its place under that heading
icon: shield-check      # a name from src/icons.ts
---
```

- One topic per page, and text that makes sense without pictures: the same files are meant to teach magenticX's own agents about the product.
- Write links as `/docs/guide/chat`. A numbered list is shown as steps. A callout is `:::note`, `:::tip` or `:::caution`.
- Name buttons exactly as the app does (`../src/**/locales/en.json`).
- Write `CONTACT_EMAIL` where the contact address goes. The address itself is in `src/contact.mjs` only.
- A legal page changes together with what the code does, and gets a new `version` and `updated`.
- Addresses that buttons elsewhere point to are listed in `scripts/verify.mjs`. Do not rename them.

New tabs and groups go in `src/navigation.ts`, with their names in `src/content/i18n/en.json`. A page appears only when its file exists.

## Pages that are planned

Every part of the app has its page. These wait for the app itself:

| Tab | Page | When |
| --- | --- | --- |
| Guide | Notifications, Storage, Safety | Their settings pages do more than announce themselves |
| Guide | The webhook trigger, in Workflows and Workflow steps | It can be used |
| Mobile app | Installing from a store | The app is open to everybody |

## For programs

The build also writes `/docs/llms.txt` (the list of pages), `/docs/llms-full.txt` (all of them in one file) and every page as Markdown beside it (`/docs/guide/chat.md`).

## Another language

Add the language to `locales` in `astro.config.mjs`, its words in `src/content/i18n/<code>.json`, and its pages in `src/content/docs/<code>/`.
`src/docs.ts` and `src/pages/` then need to be told to keep the languages apart; today they read one.

## Why it is built this way

The app's Content-Security-Policy allows scripts only as files from its own address: nothing inline, no WebAssembly, no other host. Next.js based sites put scripts into each page, so they were ruled out. Starlight's own search needs WebAssembly, so `src/components/Search.astro` replaces it with [MiniSearch](https://github.com/lucaong/minisearch) over a file made at build time.
