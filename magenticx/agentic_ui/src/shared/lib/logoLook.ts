/**
 * How a site's icon should sit on its tile, read once from its own pixels.
 *
 * Icons come in two makes. Some are finished app icons, a mark on a coloured
 * square (Exa, Cloudflare): boxed on a white plate they look like stamps, so
 * they fill the tile. The rest are bare marks (GitHub, Hugging Face), which
 * need a tile behind them; one drawn in plain black would vanish on a dark
 * one, so it is flipped to white there.
 */
export type LogoLook =
  /** A finished icon: it is the tile. */
  | "fill"
  /** A bare mark, on a quiet tile. */
  | "mark"
  /** A bare mark in black or grey: white on a dark theme. */
  | "ink"
  /** Dark but coloured, too small, or unreadable: on the white plate, right for any logo. */
  | "plate";

const SIDE = 32;
/** An icon smaller than this is too little to read, or to fill a tile with. */
const MIN_PIXELS = 16;
/** Many icons are a few pixels off a square (Cloudflare's is 99 × 96): nothing of them is lost. */
const NEARLY_SQUARE = 0.08;
const OPAQUE = 200;
const EDGE_POINTS = [10, 16, 22];
const EDGE_SPREAD = 70;
const INK_LUMA = 70;
const INK_CHROMA = 40;

const looks = new Map<string, LogoLook>();

/** The look already read for a host, if any. */
export const knownLogoLook = (host: string): LogoLook | undefined => looks.get(host);

/** What the icon's pixels say (32 × 32 RGBA). */
export function lookOfPixels(pixels: Uint8ClampedArray): LogoLook {
  // Points along each edge, not the corners: many finished icons are already rounded. One plain
  // colour all round is a background; a drawing that reaches the edge (Notion's cube) would be cut.
  const edge = EDGE_POINTS.flatMap((at) => [[at, 1], [1, at], [SIDE - 2, at], [at, SIDE - 2]]).map(([x, y]) => (y * SIDE + x) * 4);
  const plain = [0, 1, 2].every((channel) => {
    const values = edge.map((start) => pixels[start + channel]);
    return Math.max(...values) - Math.min(...values) <= EDGE_SPREAD;
  });
  if (plain && edge.every((start) => pixels[start + 3] > OPAQUE)) return "fill";
  let luma = 0;
  let chroma = 0;
  let count = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index + 3] < 120) continue;
    const [red, green, blue] = [pixels[index], pixels[index + 1], pixels[index + 2]];
    luma += 0.3 * red + 0.59 * green + 0.11 * blue;
    chroma += Math.max(red, green, blue) - Math.min(red, green, blue);
    count += 1;
  }
  if (!count) return "plate";
  if (luma / count >= INK_LUMA) return "mark";
  return chroma / count < INK_CHROMA ? "ink" : "plate";
}

/** Read a loaded icon (same-origin, so its pixels are readable) and remember the answer for its host. */
export function readLogoLook(host: string, image: HTMLImageElement): LogoLook {
  let look: LogoLook = "plate";
  const { naturalWidth: width, naturalHeight: height } = image;
  if (Math.min(width, height) >= MIN_PIXELS && Math.abs(width - height) <= NEARLY_SQUARE * Math.max(width, height)) {
    const canvas = document.createElement("canvas");
    canvas.width = SIDE;
    canvas.height = SIDE;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (context) {
      try {
        context.drawImage(image, 0, 0, SIDE, SIDE);
        look = lookOfPixels(context.getImageData(0, 0, SIDE, SIDE).data);
      } catch {
        // An image the browser will not let us read keeps the plate.
      }
    }
  }
  looks.set(host, look);
  return look;
}

/** Forget every look (tests). */
export const resetLogoLooks = (): void => looks.clear();
