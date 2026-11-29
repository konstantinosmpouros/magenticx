import { useState } from "react";

import {
  readRecentIcons,
  withRecentIcon,
  writeRecentIcons,
} from "@/features/agents/lib/recentIcons";

/** The icon picker's Recent row, read once and saved on every pick. */
export function useRecentIcons() {
  const [recent, setRecent] = useState<string[]>(readRecentIcons);
  const remember = (name: string) => {
    const next = withRecentIcon(recent, name);
    writeRecentIcons(next);
    setRecent(next);
  };
  return { recent, remember };
}
