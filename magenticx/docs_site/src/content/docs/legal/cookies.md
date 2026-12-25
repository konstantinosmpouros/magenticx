---
title: Cookie policy
description: Every cookie magenticX sets and everything it keeps in your browser, with its purpose and lifetime.
section: legal
group: documents
order: 4
icon: cookie
version: '1.1'
updated: December 2026
---

Cookies are small files a website stores in your browser. This policy lists every cookie magenticX sets, what each one is for and how long it lasts, together with what the app and this documentation keep in your browser's own storage.

magenticX uses only what it needs to sign you in, keep you signed in safely, and remember how you like the interface. There are no analytics, advertising or tracking cookies, and nothing is used to follow you across other websites.

## Strictly necessary cookies

These cookies make sign-in and security work. The platform cannot run without them, and they do not need your consent. All of them belong to this site, are sent only over encrypted connections, and are limited to this site. Scripts in the page cannot read them, except the CSRF cookie. The beginning of their names, `__Host-`, locks them to this exact site.

| Cookie | Purpose | Lasts |
| --- | --- | --- |
| `__Host-mx_session` | Keeps you signed in: your current session token. | 8 hours |
| `__Host-mx_refresh` | Renews your session quietly, so you are not signed out while you work. | Up to 20 days; ends after 12 days without use |
| `__Host-mx_csrf` | Protects your actions against cross-site request forgery. The app reads it and sends it back with every change you make. | Same as the refresh cookie |
| `__Host-mx_device` | Lets one browser switch between several accounts you signed in to. Cleared when you choose **Log out of all accounts**. | Up to 20 days |
| `__Host-mx_oidc` | Ties the sign-in on your provider's page to your browser, so nobody else can complete your sign-in. | 10 minutes, removed once you are signed in |

This documentation sets no cookies.

## Kept in your browser by the app

The app also keeps some things in your browser's storage, so that it opens quickly and the way you left it. They stay on your device. Clearing your browser's site data removes them, and the app then opens with its defaults.

| Name | Purpose | Lasts |
| --- | --- | --- |
| `mx_cookie_consent` | Remembers that you have seen the cookie notice. | Until you clear site data |
| `mx_auth_session` | A copy of your profile and last open conversation, so the app reopens where you left it. | 1 hour |
| `mx_ui_state` | A copy of what the app shows first: the list of your conversations with their titles and the beginning of the last message, your agents, your skills, your preferences, and the layout. | Until you clear site data |
| `agent-draft:` and an identifier | An agent you were building and did not save, so that you can continue it. | Until you save or discard it, or clear site data |
| `theme`, `mx_ui_language` | Your theme and the language of the menus. | Until you clear site data |
| `mx_avatar`, `mx_voice_face` | Your avatar with its place, and whether voice mode shows the voice or the avatar. | Until you clear site data |
| Other interface choices | Open parts of the sidebar, the size of side panels, how lists are shown, the effort for each agent, the canvas mode, and the agents and icons you picked lately. | Until you clear site data |
| Items of one tab | Which version of a conversation you are viewing, and small details of the welcome and the private chat. | Until you close the tab |

## Kept in your browser by this documentation

| Name | Purpose | Lasts |
| --- | --- | --- |
| `mx_docs_theme` | Light or dark, if you chose one here. Until then the documentation follows the theme of the app or of your device. | Until you clear site data |
| `sl-sidebar-state` | The position of the menu. | Until you close the tab |

## Third-party cookies

magenticX itself sets no third-party cookies. Some services the platform relies on may set their own, under their own policies:

- **Your sign-in provider** sets cookies on its own pages when you sign in, for example Microsoft.
- **Microsoft's Office Online viewer** may set cookies when you preview a Word, Excel or PowerPoint file.
- **Cloudflare**, which delivers the site, may set strictly necessary security cookies, such as `__cf_bm`, to protect it from automated abuse.

These cookies are governed by the privacy statements of those companies.

## Managing cookies

You can see, block or delete cookies in your browser's settings. Every magenticX cookie is strictly necessary, so blocking them prevents you from signing in.

Signing out removes the session cookies straight away. **Log out of all accounts** also removes the device cookie. Clearing your browser's site data removes everything listed on this page.

## Changes to this policy

We update this policy whenever the cookies or the information stored in your browser change. The date at the top of the page shows the latest version. Continued use of the platform after a change means you accept the updated policy.

## Contact

Questions about cookies or your data? Write to [CONTACT_EMAIL](mailto:CONTACT_EMAIL).
