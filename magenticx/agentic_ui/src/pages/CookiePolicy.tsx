import { Cookie } from "lucide-react";

import { LegalContactLink, LegalPage, type LegalSection } from "@/shared/ui/legal-page";

/**
 * The Cookie Policy (`/cookies`), opened from the Help menu in a new tab. It
 * lists what the app actually stores: the bridge's five session cookies
 * (`core/auth/session.py`, names and lifetimes from `core/settings.py`) and the
 * browser-storage keys the UI keeps on the device. Keep it in step with them
 * when a cookie or a storage key is added, renamed or dropped.
 */

const sections: LegalSection[] = [
  {
    title: "What This Policy Covers",
    body: "Cookies are small files a website stores in your browser. This policy lists every cookie magenticX sets, what each one is for and how long it lasts, together with the information the app keeps in your browser's local storage. magenticX uses only what it needs to sign you in, keep you signed in safely and remember how you like the interface. There are no analytics, advertising or tracking cookies, and nothing is used to follow you across other websites.",
  },
  {
    title: "Strictly Necessary Cookies",
    body: "These cookies make sign-in and security work, so the platform cannot run without them and they do not need your consent. All of them are first-party, sent only over encrypted connections (Secure) and limited to this site (SameSite). All except the CSRF cookie are HttpOnly, so scripts in the page cannot read them. In production their names carry the __Host- prefix, which locks them to this exact site.",
    table: {
      columns: ["Cookie", "Purpose", "Lasts"],
      rows: [
        ["__Host-mx_session", "Keeps you signed in: your current session token.", "8 hours"],
        ["__Host-mx_refresh", "Renews your session quietly so you are not signed out while you work.", "Up to 20 days; ends after 12 days without use"],
        ["__Host-mx_csrf", "Protects your actions against cross-site request forgery. The app reads it and sends it back with every change you make.", "Same as the refresh cookie"],
        ["__Host-mx_device", "Lets one browser switch between several accounts you signed in to. Cleared when you choose “Log out of all accounts”.", "Up to 20 days"],
        ["__Host-mx_oidc", "Ties the sign-in on your provider's page to your browser, so nobody else can complete your sign-in.", "10 minutes, removed once you are signed in"],
      ],
    },
  },
  {
    title: "Information Stored in Your Browser",
    body: "Besides cookies, the app keeps some things in your browser's storage, so that it opens quickly and the way you left it. They stay on your device. Clearing your browser's site data removes them, and the app then opens with its defaults.",
    table: {
      columns: ["Key", "Purpose", "Lasts"],
      rows: [
        ["mx_cookie_consent", "Remembers that you have seen the cookie notice, so it is not shown again.", "Until you clear site data"],
        ["mx_auth_session", "A short-lived copy of your profile and last open conversation, so the app reopens where you left it.", "1 hour"],
        ["mx_ui_state", "A copy of what the app shows first: the list of your conversations with their titles and the beginning of the last message, your agents, your skills, your preferences, and the layout.", "Until you clear site data"],
        ["agent-draft: and an identifier", "An agent you were building and did not save, so that you can continue it.", "Until you save or discard it, or clear site data"],
        ["theme, mx_ui_language", "Your theme and the language of the menus.", "Until you clear site data"],
        ["mx_avatar, mx_voice_face", "Your avatar with its place, and whether voice mode shows the voice or the avatar.", "Until you clear site data"],
        ["Other interface choices", "Open parts of the sidebar, the size of side panels, how lists are shown, the effort for each agent, the canvas mode, and the agents and icons you picked lately.", "Until you clear site data"],
        ["Items of one tab", "Which version of a conversation you are viewing, and small details of the welcome and the private chat.", "Until you close the tab"],
      ],
    },
  },
  {
    title: "Third-Party Cookies",
    body: "magenticX itself sets no third-party cookies. Some services the platform relies on may set their own, under their own policies: your sign-in provider, for example Microsoft, sets cookies on its own pages when you sign in, and Microsoft's Office Online viewer may do so when you preview a Word, Excel or PowerPoint file. Cloudflare, which delivers the site, may set strictly necessary security cookies (such as __cf_bm) to protect it from automated abuse. These cookies are governed by the privacy statements of those companies.",
  },
  {
    title: "Managing Cookies",
    body: "You can see, block or delete cookies in your browser's settings. Because every magenticX cookie is strictly necessary, blocking them prevents you from signing in. Signing out removes the session cookies straight away; “Log out of all accounts” also removes the device cookie. Clearing your browser's site data removes everything listed on this page.",
  },
  {
    title: "Changes to This Policy",
    body: "We update this policy whenever the cookies or the information stored in your browser change. The date at the top of the page shows the latest version. Continued use of the platform after a change means you accept the updated policy.",
  },
];

export default function CookiePolicy() {
  return (
    <LegalPage
      icon={<Cookie size={18} />}
      title="Cookie Policy"
      heading="Cookie Policy"
      intro="Which cookies magenticX uses, what each one does and how long it lasts. Only what is needed to sign you in, keep you safe and remember your preferences: no tracking."
      lastUpdated="December 2026"
      version="v1.1"
      idPrefix="cp"
      sections={sections}
      footer={
        <>
          Questions about cookies or your data? Write to <LegalContactLink />.
        </>
      }
    />
  );
}
