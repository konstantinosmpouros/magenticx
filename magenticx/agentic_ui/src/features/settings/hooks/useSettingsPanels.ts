import { useCallback, useState } from "react";

import { pluginsKindForSettingsTab } from "@/features/settings/lib/settingsTabs";
import type { PluginsKind } from "@/shared/lib/types";

type UseSettingsPanelsOptions = {
  /** Store setter — the active tab is persisted, so it lives outside this hook. */
  setActiveProfileTab: (tab: string) => void;
  requestPersist: () => void;
  /**
   * Open the Plugins page on a tab. Skills, connectors and the Plugins stub
   * left Settings for that page (plan 39); opening Settings on one of their old
   * ids goes there instead. The shell owns routing, so it hands this in.
   */
  openPluginsPage: (kind: PluginsKind) => void;
};

/**
 * Open/closed state for the four settings surfaces reachable from the sidebar
 * profile menu: the full settings panel, the small "Edit profile" card, and the
 * Shortcuts and Help reference panels.
 *
 * Grouped rather than left as four loose booleans because they are addressed as
 * a set — the Escape/click-away cascade closes whichever is topmost, and the
 * keyboard shortcuts open them by name. Each surface exposes explicit
 * open/close callbacks so callers never have to inline a `() => setShow…(true)`
 * arrow, which would be a new function identity on every render of the shell.
 */
export function useSettingsPanels({
  setActiveProfileTab,
  requestPersist,
  openPluginsPage,
}: UseSettingsPanelsOptions) {
  const [showUserProfile, setShowUserProfile] = useState(false);
  // The small "Edit profile" dialog opened from the sidebar profile menu —
  // separate surface from the full settings panel, ChatGPT-style.
  const [showEditProfile, setShowEditProfile] = useState(false);
  // Dedicated reference panels (not settings sections), opened from the
  // sidebar profile menu's Help submenu and the Alt+/ shortcut.
  const [showShortcutsPanel, setShowShortcutsPanel] = useState(false);
  const [showHelpPanel, setShowHelpPanel] = useState(false);
  const [showProblemReport, setShowProblemReport] = useState(false);
  // The small Language dialog (plan 54), opened from the profile menu. A Radix
  // dialog: it closes itself on Escape, so it stays out of the shell's cascade.
  const [showLanguageDialog, setShowLanguageDialog] = useState(false);

  const openProfilePanel = useCallback(
    (tab: string = "general") => {
      // A tab that moved to the Plugins page opens that page, not an empty
      // Settings panel on General.
      const pluginsTab = pluginsKindForSettingsTab(tab);
      if (pluginsTab) {
        setShowUserProfile(false);
        openPluginsPage(pluginsTab);
        return;
      }
      setActiveProfileTab(tab);
      setShowUserProfile(true);
      requestPersist();
    },
    [requestPersist, setActiveProfileTab, openPluginsPage],
  );

  const closeProfilePanel = useCallback(() => setShowUserProfile(false), []);
  const openEditProfile = useCallback(() => setShowEditProfile(true), []);
  const closeEditProfile = useCallback(() => setShowEditProfile(false), []);
  const openShortcutsPanel = useCallback(() => setShowShortcutsPanel(true), []);
  const closeShortcutsPanel = useCallback(() => setShowShortcutsPanel(false), []);
  const openHelpPanel = useCallback(() => setShowHelpPanel(true), []);
  const closeHelpPanel = useCallback(() => setShowHelpPanel(false), []);
  const openProblemReport = useCallback(() => setShowProblemReport(true), []);
  const closeProblemReport = useCallback(() => setShowProblemReport(false), []);
  const openLanguageDialog = useCallback(() => setShowLanguageDialog(true), []);
  const closeLanguageDialog = useCallback(() => setShowLanguageDialog(false), []);

  return {
    showUserProfile,
    showEditProfile,
    showShortcutsPanel,
    showHelpPanel,
    showProblemReport,
    showLanguageDialog,
    openProfilePanel,
    closeProfilePanel,
    openEditProfile,
    closeEditProfile,
    openShortcutsPanel,
    closeShortcutsPanel,
    openHelpPanel,
    closeHelpPanel,
    openProblemReport,
    closeProblemReport,
    openLanguageDialog,
    closeLanguageDialog,
    /** Logout clears the panel directly; exposed for that one caller. */
    setShowUserProfile,
  };
}
