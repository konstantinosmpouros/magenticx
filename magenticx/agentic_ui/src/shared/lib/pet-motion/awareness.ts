/**
 * What the resting pet notices on the page, between scenes. It looks at what
 * the user is doing and holds its head and face to match:
 *
 * - a suggestion under the pointer: it perks up and looks at it;
 * - the send button with a draft ready: it grins and quivers with excitement;
 * - the headline under the pointer: it leans down to read along;
 * - typing: its eyes follow the caret, with a small nod per key;
 * - the pointer moving: its head leans that way; lingering close by, it gets
 *   curious;
 * - the composer focused: it perks up and looks at it.
 *
 * It only writes the rig's base channels, and only while nothing plays: a
 * scene, an act, a hover on the pet, sleep, a run and a private persona all
 * come first (`rest` hands the channels back). It reads the page in the input
 * events, while styles are clean, and never per frame.
 */
import { PET_AWARE } from "@/shared/lib/consts/petMotion";
import type { PetAttention, PetEnv, PetHead, PetPoint } from "@/shared/lib/types/petMotion";

import { perk } from "./acts";
import { gazeAt } from "./math";
import type { PetRig } from "./rig";

/** The head follows the eyes a little: a lean and a tilt, `k` times the usual. */
function lean([x, y]: [number, number], k = 1, s = 1): PetHead {
  return { x: x * 2.4 * k, y: Math.max(-1.5, y * 2.2 * k), r: x * 6 * k, sx: s, sy: s };
}

/** Whether a page point is inside an element's box. */
function inside(el: HTMLElement | null, p: PetPoint) {
  const r = el?.getBoundingClientRect();
  return !!r && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
}

/** Where the caret is on the page, close enough to look at: from the text of its line, without a layout. */
function caretPoint(field: HTMLTextAreaElement, ink: CanvasRenderingContext2D | null): PetPoint {
  const r = field.getBoundingClientRect();
  const line = field.value.slice(0, field.selectionStart ?? field.value.length).split("\n").at(-1) ?? "";
  if (ink) ink.font = getComputedStyle(field).font;
  const width = ink?.measureText(line).width ?? 0;
  // A line longer than the field has wrapped: the caret is on its last row.
  return { x: r.left + (r.width ? width % r.width : 0), y: r.bottom - Math.min(24, r.height / 2) };
}

export class PetAwareness {
  private near = 0;
  private pointer: (PetPoint & { t: number }) | null = null;
  private keyAt = -Infinity;
  private perkedAt = -Infinity;
  private over: { kind: "chip" | "send" | "headline"; el: HTMLElement } | null = null;
  private caret: PetPoint | null = null;
  private quiver: Animation | null = null;
  private ink: CanvasRenderingContext2D | null = null;
  private resting = true;

  constructor(
    private rig: PetRig,
    private env: () => PetEnv,
    /** Whether anything comes first right now (asleep, a run, the pointer on the pet). */
    private away: () => boolean,
  ) {}

  /** The pointer moved over `target`. */
  move(now: number, x: number, y: number, target: EventTarget | null) {
    this.pointer = { x, y, t: now };
    const before = this.over?.el;
    this.over = this.under({ x, y }, target);
    if (this.over?.kind === "chip" && this.over.el !== before) this.perkUp(now);
    this.update(now);
  }

  /** A key changed the composer's text. */
  typed(now: number, field: HTMLTextAreaElement) {
    this.keyAt = now;
    if (this.away() || this.rig.busy) return;
    this.ink ??= document.createElement("canvas").getContext("2d");
    this.caret = caretPoint(field, this.ink);
    this.env()
      .part("jolt")
      ?.animate([{ transform: "translateY(0)" }, { transform: "translateY(1.6%) scale(1.01, 0.99)" }, { transform: "translateY(0)" }], {
        duration: 200,
        easing: "ease-out",
      });
    this.update(now);
  }

  /** The composer took the focus. */
  focused(now: number) {
    this.perkUp(now);
  }

  /** Looks again: what it noticed goes stale after a while (the stage's timer calls this). */
  update(now: number) {
    // The perk is its own: it keeps looking at what made it hop.
    if (this.away() || (this.rig.busy && this.rig.busy !== perk.id)) {
      this.rest();
      return;
    }
    const seen = this.attention(now);
    this.excite(this.over?.kind === "send" && seen.face === "grin wide");
    if (!seen.gaze && !seen.head && !seen.face) {
      this.rest();
      return;
    }
    this.resting = false;
    this.rig.base = { ...this.rig.base, ...seen };
  }

  /** Hands the face, eyes and head back (before a scene, a hover, sleep). */
  rest() {
    this.excite(false);
    if (this.resting) return;
    this.resting = true;
    this.rig.base = { ...this.rig.base, face: null, gaze: null, head: null };
  }

  /** Stops for good (unmount). */
  destroy() {
    this.excite(false);
  }

  /** A little hop of interest, not more than one every so often. */
  private perkUp(now: number) {
    if (this.away() || this.rig.busy || now - this.perkedAt < PET_AWARE.perkEvery) return;
    this.perkedAt = now;
    void this.rig.play(perk);
  }

  /** What is under the pointer that it cares about. */
  private under(p: PetPoint, target: EventTarget | null): PetAwareness["over"] {
    const { chips, composer, headline } = this.env().targets;
    const button = target instanceof Element ? target.closest<HTMLElement>("button") : null;
    if (button && chips?.contains(button)) return { kind: "chip", el: button };
    if (button && composer?.contains(button) && button.hasAttribute("data-pet-send")) return { kind: "send", el: button };
    // The greeting lets the pointer through, so the headline is found by its box.
    if (headline && !composer?.contains(target as Node | null) && inside(headline, p)) return { kind: "headline", el: headline };
    return null;
  }

  /** What it looks at and how it holds itself right now. */
  private attention(now: number): PetAttention {
    const env = this.env();
    const { S, geometry, targets } = env;
    const look = (p: PetPoint, reach?: number) => {
      const at = env.toStage(p.x, p.y);
      return gazeAt(S, geometry, at.x, at.y, reach);
    };
    const centre = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };
    const p = this.pointer && now - this.pointer.t < PET_AWARE.pointerFresh ? this.pointer : null;
    const field = targets.composer?.querySelector("textarea") ?? null;
    const typing = now - this.keyAt < PET_AWARE.typingFresh;

    if (p && this.over?.el.isConnected) {
      if (this.over.kind === "headline") {
        const gaze = look(p, 1.3);
        return { gaze, face: "wide tiny", head: { x: gaze[0] * 3, y: 5.5, r: gaze[0] * 8, sx: 1.04, sy: 1.04 } };
      }
      const gaze = look(centre(this.over.el));
      if (this.over.kind === "chip") return { gaze, face: "wide", head: lean(gaze, 3, 1.05) };
      const ready = !!field?.value.trim();
      return { gaze, face: ready ? "grin wide" : "tiny", head: lean(gaze, 3, 1.04) };
    }
    if (typing && this.caret) {
      const gaze = look(this.caret);
      return { gaze, face: "tiny", head: { x: gaze[0] * 3, y: 3.5, r: gaze[0] * 7, sx: 1.02, sy: 1.02 } };
    }
    if (p) {
      // The Companion's own eyes already follow the pointer: only the head joins in.
      const gaze = look(p);
      const at = env.toStage(p.x, p.y);
      const close = Math.hypot(at.x - S / 2, at.y - 0.46 * S) < PET_AWARE.nearStages * S;
      this.near = close ? this.near || now : 0;
      if (close && now - this.near > PET_AWARE.curiousAfter) {
        return { gaze: null, face: "wide o", head: { x: gaze[0] * 6, y: -1, r: gaze[0] * 14 + 4, sx: 1.06, sy: 1.06 } };
      }
      return { gaze: null, face: null, head: lean(gaze) };
    }
    this.near = 0;
    if (field && document.activeElement === field && !field.value) {
      const gaze = look(centre(field));
      return { gaze, face: "tiny", head: lean(gaze, 1.2, 1.01) };
    }
    return { gaze: null, face: null, head: null };
  }

  /** The excited quiver over the send button, on or off. */
  private excite(on: boolean) {
    if (!on) {
      this.quiver?.cancel();
      this.quiver = null;
      return;
    }
    const steady = "scale(1.03, 0.97)";
    this.quiver ??=
      this.env()
        .part("jolt")
        ?.animate(
          [
            { transform: `translate(0, 0) ${steady}` },
            { transform: `translate(-0.8%, -1.2%) ${steady}` },
            { transform: `translate(0.8%, 0) ${steady}` },
            { transform: `translate(-0.4%, -0.8%) ${steady}` },
            { transform: `translate(0, 0) ${steady}` },
          ],
          { duration: 260, iterations: Infinity },
        ) ?? null;
  }
}
