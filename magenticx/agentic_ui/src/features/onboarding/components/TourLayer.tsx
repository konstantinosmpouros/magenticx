// The first-visit welcome's tour (plan 49, Phase D; decision 4): the welcome
// steps on the one tour engine (GuidedTour), which the Get started lessons
// share. Mounted by the shell while the welcome store says "tour".
import { useCallback, useMemo } from "react";

import { firstNameOf } from "@/features/auth/lib/welcome";
import { GuidedTour } from "@/features/onboarding/components/GuidedTour";
import { goodbyeLine, stepsFor } from "@/features/onboarding/lib/tourSteps";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useProviderList } from "@/shared/hooks/useProviderData";
import { useWelcomeStore } from "@/shared/stores/welcomeStore";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/**
 * The welcome tour over the workspace, started once the story's pet has
 * landed and the chat's composer is there. It ends the tour in the welcome
 * store when it is closed (✕, Skip, Esc) or finished (the goodbye, then
 * gone); the Get started card shows from then on.
 */
export default function TourLayer() {
  const finishTour = useWelcomeStore((s) => s.finishTour);
  const profile = useWorkspaceStore((s) => s.userProfile);
  // The rail's steps need the desktop sidebar: below its breakpoint the menu step stands in.
  const isMobile = useIsMobile();
  // The provider step is left out once the user has an active provider (it asks them to add one).
  const userId = useWorkspaceStore((s) => s.userId);
  const providers = useProviderList(userId);
  const hasProvider = Boolean(providers.data?.some((provider) => provider.state === "active"));
  const steps = useMemo(() => stepsFor(isMobile, hasProvider), [isMobile, hasProvider]);
  // The last step leaves the rail as it was before the tour: closed.
  const closeSidebar = useCallback(() => useWorkspaceStore.getState().setSidebarOpen(false), []);

  return (
    <GuidedTour
      steps={steps}
      readyTarget="composer"
      goodbye={goodbyeLine(firstNameOf(profile))}
      onComplete={closeSidebar}
      onExit={finishTour}
    />
  );
}
