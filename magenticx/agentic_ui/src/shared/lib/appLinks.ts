/**
 * Links in an answer to the app's own pages: "[Connectors](/plugins)".
 *
 * The agent knows these addresses (`platform_prompt.py`, `user_setup`) and links
 * the page it sends the user to. They open here, in the app, instead of in a new
 * tab. A closed list of first segments, and only a path of this site: anything
 * else a model or a web page writes stays an ordinary link. "/?prompt=…" is a
 * new chat with its message already written (`usePreparedChat`).
 */
const APP_PAGE =
  /^\/(?:(?:agents|artifacts|automations|c|plugins|schedules|settings|workflows)(?=[/?#]|$)|\?(?:prompt|agent)=)[^\s\\]*$/;
/** The documentation: pages of this site that are not the app's, so they open in a new tab. */
const GUIDE_PAGE = /^\/docs(?:\/[a-z0-9-]+)*\/?(?:#[\w-]+)?$/;
const SETTINGS_PAGE = /^\/settings\/([a-z-]+)\/?$/;

/** The route of one Settings page, for a link opened on its own (a new tab, the phone's browser). */
export const SETTINGS_ROUTE = "/settings/:section";

/** Whether a link goes to one of the app's pages. */
export const isAppLink = (href: string | undefined): href is string => Boolean(href && APP_PAGE.test(href));

/** Whether a link goes to a page of the documentation. */
export const isGuideLink = (href: string | undefined): href is string => Boolean(href && GUIDE_PAGE.test(href));

/** The Settings section a link names: Settings is a panel over the page, not a page of its own. */
export const settingsSectionOf = (href: string): string | null => SETTINGS_PAGE.exec(href)?.[1] ?? null;
