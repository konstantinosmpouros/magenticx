/**
 * The geometry of the welcome's last chapter from 640px wide (TeamHub): five
 * stars around the pet, each joined to it by a line. Everything is in px
 * around the pet's centre (y down). Positions follow the approved mock-up at
 * 1280px and scale with the window (`s = min(1, width / 1280)`), so the
 * constellation stays a constellation down to a narrow desktop window; the
 * text never scales, it stays readable. Kept apart from the component so the
 * story can reserve the constellation's room around the pet from the same
 * numbers.
 */

export type HubPoint = { x: number; y: number };

/** One star's place: its centre, and how wide its label column under it may be. */
export type HubNode = HubPoint & { width: number };

/** The constellation laid out for one window width. */
export type HubLayout = {
  nodes: HubNode[];
  /** The faint dotted ring around the pet. */
  orbit: number;
  /** How far the constellation reaches above and below the pet's centre (star tops, label feet). */
  above: number;
  below: number;
};

/** The window width the mock-up's positions are drawn for; narrower, they scale down. */
const DESIGN_WIDTH = 1280;
/** A star's radius (the star is 50px round). */
export const STAR_RADIUS = 25;
/** The gap between a star and the label under it. */
export const LABEL_GAP = 10;
/** A label column's widest (the mock-up's node). */
const LABEL_MAX = 230;
/** The space kept between two labels side by side on the bottom row. */
const LABEL_SPACING = 14;
/**
 * The vertical scale never drops below this. Scaled down as far as the width,
 * the top stars' labels would sit on the lines to the bottom stars; a little
 * more height keeps every line clear of every label (and hubLayout adds more
 * when a top star's unfolded detail needs it).
 */
const MIN_VERTICAL_SCALE = 0.72;
/** The vertical scale's ceiling while it makes room for the top stars' details, and its step. */
const MAX_VERTICAL_SCALE = 1.4;
const VERTICAL_STEP = 0.01;
/** The least room kept between an unfolded top label and the bottom star or line under it. */
const DETAIL_CLEAR = 8;
/** No star comes closer to the pet's centre than this, so its line is never a stub. */
const MIN_REACH = 140;
/** The dotted ring's radius at full size, and its least gap outside the pet. */
const ORBIT = 150;
const ORBIT_CLEAR = 16;
/** A label line's widest (the label column's text is narrower than the column). */
const LINE_MAX = 210;
/** An average 12px character, and the role's and the detail's line heights. */
const CHAR_WIDTH = 5.6;
const LINE_HEIGHT = 16.2;
const DETAIL_LINE_HEIGHT = 16;
/** A label's fixed part under its star's centre: the gap and the name. */
const LABEL_BASE = STAR_RADIUS + LABEL_GAP + 20 + 3;
/** The unfolded detail's spacing: over its first line, and between its lines. */
const DETAIL_TOP = 8;
const DETAIL_BETWEEN = 4;
/** What the room above the top stars keeps clear (their glow). */
const GLOW_ROOM = 14;

/** A star's text, as far as its room goes: its one line and the lines it unfolds. */
export type HubText = { line: string; lines: string[]; quoted?: boolean };

/**
 * The stars in landing order, at full size: Omni upper left, your agents &
 * knowledge upper right, automations lower left, plugins lower right, voice
 * at the bottom. `bottom` marks the row whose labels sit side by side and so
 * share the width between them; `under` is the bottom star on a top star's side.
 */
const SPOTS: (HubPoint & { bottom?: boolean; under?: number })[] = [
  { x: -300, y: -120, under: 2 },
  { x: 300, y: -120, under: 3 },
  { x: -330, y: 150, bottom: true },
  { x: 330, y: 150, bottom: true },
  { x: 0, y: 195, bottom: true },
];

/** The scale for a window this wide: 1 from the mock-up's 1280px up, smaller below it. */
export function hubScale(viewportWidth: number): number {
  return Math.min(1, viewportWidth / DESIGN_WIDTH);
}

/** How many lines `text` wraps to in a column this wide (estimated from its length). */
const wraps = (text: string, width: number) =>
  Math.max(1, Math.ceil((text.length * CHAR_WIDTH) / Math.min(LINE_MAX, width)));

/** How far a star's label reaches under its centre, its detail unfolded. */
function openDepth(text: HubText | undefined, width: number): number {
  if (!text) return LABEL_BASE + LINE_HEIGHT;
  const detail = text.lines.reduce(
    (sum, line) => sum + wraps(text.quoted ? `“${line}”` : line, width) * DETAIL_LINE_HEIGHT,
    DETAIL_TOP + DETAIL_BETWEEN * Math.max(0, text.lines.length - 1),
  );
  return LABEL_BASE + wraps(text.line, width) * LINE_HEIGHT + detail;
}

/**
 * The constellation for a window this wide around a pet this big. The
 * bottom row's labels narrow with the window (each as wide as the distance
 * between neighbouring stars allows), so automations, voice and plugins never
 * run into each other, even unfolded; the top row keeps its full width.
 * `texts` are the stars' texts in landing order: the room under the pet is
 * reserved for the bottom row unfolded, and the stars spread taller until a
 * top star's unfolded detail clears the bottom star and the line under it.
 */
export function hubLayout(viewportWidth: number, petSize: number, texts: HubText[]): HubLayout {
  const sx = hubScale(viewportWidth);
  const bottomWidth = Math.min(LABEL_MAX, Math.round(Math.abs(SPOTS[2].x) * sx) - LABEL_SPACING);
  const place = (sy: number): HubNode[] =>
    SPOTS.map((spot) => {
      let x = spot.x * sx;
      let y = spot.y * sy;
      const reach = Math.hypot(x, y);
      if (reach < MIN_REACH) {
        x *= MIN_REACH / reach;
        y *= MIN_REACH / reach;
      }
      // Rounded: the positions end up in style attributes.
      return { x: Math.round(x), y: Math.round(y), width: spot.bottom ? bottomWidth : LABEL_MAX };
    });
  // A top star's unfolded label must end above the bottom star on its side,
  // and above the line from the pet to that star where the label's inner edge is.
  const clear = (nodes: HubNode[]) =>
    SPOTS.every((spot, i) => {
      if (spot.under === undefined) return true;
      const top = nodes[i];
      const under = nodes[spot.under];
      const foot = top.y + openDepth(texts[i], top.width) + DETAIL_CLEAR;
      const inner = Math.abs(top.x) - Math.min(LINE_MAX, top.width) / 2;
      const lineY = (under.y / Math.abs(under.x)) * inner;
      return foot <= under.y - STAR_RADIUS && foot <= lineY;
    });
  let sy = Math.max(sx, MIN_VERTICAL_SCALE);
  let nodes = place(sy);
  while (!clear(nodes) && sy < MAX_VERTICAL_SCALE) {
    sy += VERTICAL_STEP;
    nodes = place(sy);
  }
  return {
    nodes,
    orbit: Math.round(Math.max(ORBIT * sx, petSize / 2 + ORBIT_CLEAR)),
    above: Math.max(...nodes.map((n) => -n.y)) + STAR_RADIUS + GLOW_ROOM,
    below: Math.round(Math.max(...nodes.map((n, i) => n.y + openDepth(texts[i], n.width)))),
  };
}

/** Below this window width the chapter is a column instead (a phone). */
export const HUB_MIN_VIEWPORT = 640;

/**
 * Where the story pins its pet: one spot for every chapter, so the pet never
 * moves while the words and choices change around it.
 *
 * From 640px wide the pet sits in the vertical middle of the free band
 * between the last chapter's title band (`TITLE_BAND`) and its foot (the
 * hint, button and dots, `FOOT_BAND`) — clamped only when the constellation
 * (all five stars and their labels) would not fit between the two. On a tall
 * window the title and the foot then come in towards the constellation, no
 * further than `MAX_GAP` from it, so the whole reads as one centred
 * composition instead of a title floating far above. The earlier chapters
 * lay out around the same spot. On a phone the pet sits at the top centre
 * and everything runs below it.
 */
export type StoryStage = {
  /** The pet's centre, from the top of the story's scroll area (px). */
  petY: number;
  /** The story's least height: the window's, or what the constellation needs. */
  height: number;
  /** Where the last chapter's title starts, and its foot (the hint over the button). */
  titleTop: number;
  footTop: number;
};

/** The last chapter's title: its least distance from the top, and its height (title and subtitle). */
const TITLE_TOP = 48;
const TITLE_HEIGHT = 81;
/** The title band: the title and a gap under it. */
export const TITLE_BAND = TITLE_TOP + TITLE_HEIGHT + 12;
/** The last chapter's foot: the hint and the button, held this far off the bottom (over the dots). */
const FOOT_HEIGHT = 78;
const FOOT_BOTTOM = 44;
/** The foot band: the foot, the dots under it and a gap over it (clear of an unfolded bottom star). */
export const FOOT_BAND = FOOT_BOTTOM + FOOT_HEIGHT + 24;
/** The most room kept between the constellation and the title over it, or the hint under it. */
const MAX_GAP = 112;
/** On a phone: the pet's top edge (clear of "Skip intro"). */
const PHONE_PET_TOP = 64;

export function storyStage(viewportWidth: number, viewportHeight: number, petSize: number, layout: HubLayout): StoryStage {
  if (viewportWidth < HUB_MIN_VIEWPORT) {
    return { petY: PHONE_PET_TOP + petSize / 2, height: viewportHeight, titleTop: TITLE_TOP, footTop: 0 };
  }
  const height = Math.max(viewportHeight, TITLE_BAND + layout.above + layout.below + FOOT_BAND);
  const middle = Math.round((TITLE_BAND + (height - FOOT_BAND)) / 2);
  // Clamped so the constellation fits fully between the bands (the higher bound wins a tie: the room above).
  const highest = TITLE_BAND + layout.above;
  const lowest = height - FOOT_BAND - layout.below;
  const petY = Math.max(highest, Math.min(middle, lowest));
  return {
    petY,
    height,
    titleTop: Math.max(TITLE_TOP, petY - layout.above - MAX_GAP - TITLE_HEIGHT),
    footTop: Math.min(height - FOOT_BOTTOM - FOOT_HEIGHT, petY + layout.below + MAX_GAP),
  };
}
