/**
 * "Open Settings on this section", from anywhere in the app.
 *
 * Settings is a panel the workspace shell owns, and features may not import
 * the shell (`app/`). Places deep inside a feature — a model picker's empty
 * state, the composer's "provider is off" banner, the agent page — still need
 * a link to Settings → Providers, so they raise this event and the
 * shell (WorkspaceShell) opens the panel. A section that moved to the Plugins
 * page (`mcp`, `skills`) opens that page instead, as `openProfilePanel` does.
 */
export const OPEN_SETTINGS_EVENT = "mx:open-settings";

/** The Settings section that holds the model providers (plan 47). */
export const PROVIDERS_TAB = "providers";

export type OpenSettingsDetail = { tab: string };

/** Ask for the panel; false where no shell is there to open it (a shared conversation's page). */
export const requestOpenSettings = (tab: string): boolean => {
  if (typeof window === "undefined") return false;
  return !window.dispatchEvent(
    new CustomEvent<OpenSettingsDetail>(OPEN_SETTINGS_EVENT, { detail: { tab }, cancelable: true }),
  );
};
