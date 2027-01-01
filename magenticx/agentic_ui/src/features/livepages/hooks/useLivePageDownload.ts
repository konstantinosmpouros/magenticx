import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useToast } from "@/shared/hooks/use-toast";
import { downloadLivePage } from "@/shared/lib/api";
import { triggerBrowserDownload } from "@/shared/lib/download";
import { toastError } from "@/shared/lib/toast";
import type { LivePageVersion } from "@/shared/lib/types";

/** Downloads a version with its files as a zip, one at a time; a failure is a toast. */
export function useLivePageDownload(owner: { userId: string; conversationId: string } | null) {
  const { t } = useTranslation("livepages");
  const { toast } = useToast();
  const [downloading, setDownloading] = useState(false);
  const running = useRef(false);
  const userId = owner?.userId;
  const conversationId = owner?.conversationId;

  const download = useCallback(
    async (page: Pick<LivePageVersion, "versionId" | "folder">) => {
      if (running.current || !userId || !conversationId) return;
      running.current = true;
      setDownloading(true);
      try {
        const file = await downloadLivePage({ userId, conversationId, versionId: page.versionId }, `${page.folder}.zip`);
        // deepcode ignore DOMXSS: triggerBrowserDownload links a fresh blob: URL; the server's filename only sets the download attribute, never HTML.
        triggerBrowserDownload(file.blob, file.filename);
      } catch (error) {
        toastError(toast, t("download.failed"), error);
      } finally {
        running.current = false;
        setDownloading(false);
      }
    },
    [userId, conversationId, toast, t],
  );

  return { downloading, download };
}
