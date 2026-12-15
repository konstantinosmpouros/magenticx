/**
 * The images a tool returned (an MCP server's chart, a screenshot), as small
 * rounded thumbnails under its result — the picture only, no caption. A click
 * opens the app's image preview (`ImageLightbox`), with its zoom and download.
 *
 * Written here rather than from a shadcn part: a tile is a button with a
 * thumbnail, nothing a library adds to. The images are thumbnails the agents
 * service made (`harness/agui/previews.py`), never the originals, and only an
 * `image/*` data URL is ever built from them.
 */
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { ImageOff } from "lucide-react";

import { ImageLightbox } from "@/shared/ui/ImageLightbox";
import type { ToolResultImage } from "@/shared/lib/types";

const IMAGE_MIME = /^image\/[a-z0-9.+-]+$/i;

const TILE = "relative flex h-10 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/50";

export function ResultImageTiles({ images }: { images: ToolResultImage[] }) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState<{ src: string; name: string } | null>(null);
  if (!images.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {images.map((image, index) => {
        const label = t("parts.imageN", { n: index + 1 });
        const src =
          !image.omitted && image.preview_base64 && IMAGE_MIME.test(image.mime_type)
            ? `data:${image.mime_type};base64,${image.preview_base64}`
            : null;
        if (!src) {
          const why = t("parts.tooLargeToPreview", { label });
          return (
            <span key={index} role="img" aria-label={why} title={why} className={`${TILE} text-muted-foreground`}>
              <ImageOff className="size-4" aria-hidden />
            </span>
          );
        }
        return (
          <button
            key={index}
            type="button"
            onClick={() => setOpen({ src, name: `tool-image-${index + 1}` })}
            aria-label={t("parts.openImage", { label: label.toLowerCase() })}
            // The hit area grows to 44px tall without growing the tile.
            className={`${TILE} transition-opacity after:absolute after:-inset-y-0.5 after:inset-x-0 hover:opacity-85 focus-ring`}
          >
            <img src={src} alt="" draggable={false} className="h-full w-full object-cover" />
          </button>
        );
      })}
      <ImageLightbox src={open?.src ?? null} filename={open?.name} onClose={() => setOpen(null)} />
    </div>
  );
}
