import { useEffect, useState } from "react";

import type { IconCatalogEntry } from "@/features/agents/lib/iconSearch";

/**
 * The Lucide icon catalog (`lib/iconCatalog.ts`, ~37 KB gzipped) for the icon
 * picker, fetched as its own chunk the first time the picker opens (it mounts
 * only while open), so neither the first download nor the builder's carries it.
 * `failed` lets the picker offer a retry when the chunk cannot be fetched.
 */
const loadCatalog = () => import("@/features/agents/lib/iconCatalog");

let cached: readonly IconCatalogEntry[] | null = null;

export function useIconCatalog() {
  const [catalog, setCatalog] = useState<readonly IconCatalogEntry[] | null>(cached);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (catalog) return;
    let live = true;
    setFailed(false);
    loadCatalog()
      .then((module) => {
        cached = module.ICON_CATALOG;
        if (live) setCatalog(module.ICON_CATALOG);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [catalog, attempt]);

  return { catalog, failed, retry: () => setAttempt((n) => n + 1) };
}
