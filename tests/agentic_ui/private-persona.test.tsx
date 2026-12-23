// @vitest-environment happy-dom
import { act, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The private-mode personas: in a private chat the new chat's pet wears one
 * of seven disguises (features/chat/lib/privatePersona.ts, hooks/
 * usePrivatePersona.ts, hooks/usePersonaActing.ts, GreetingPet).
 *
 * Pinned: a new private chat never repeats the last one's persona; the
 * persona is stable within a chat (re-renders, remounts) and survives blocked
 * storage; outside private mode nothing of it renders; under reduced motion
 * the disguise swaps in at once and the pet never acts or whispers.
 */
// The app's own copy of framer-motion (the tests folder would resolve another).
const motion = vi.hoisted(() => ({ reduce: false }));
vi.mock("../../magenticx/agentic_ui/node_modules/framer-motion", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useReducedMotion: () => motion.reduce,
}));

import { GreetingPet } from "@/features/chat/components/GreetingPet";
import { usePersonaActing } from "@/features/chat/hooks/usePersonaActing";
import { usePrivatePersona } from "@/features/chat/hooks/usePrivatePersona";
import { drawQuote, endPrivatePersona, pickPrivatePersona, resumePrivatePersona, startPrivatePersona } from "@/features/chat/lib/privatePersona";
import { PERSONA_TIMING, PRIVATE_PERSONA_IDS, PRIVATE_PERSONAS, type PersonaLineKey } from "@/features/chat/lib/privatePersonas";
import { usePetName } from "@/shared/hooks/usePetName";
import { PET_NAME } from "@/shared/lib/consts";
import { Companion } from "@/shared/ui/companion";
import { i18n } from "@/shared/lib/i18n";

beforeEach(() => {
  window.sessionStorage.clear();
  motion.reduce = false;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the random pick", () => {
  it("never repeats the last persona, across the whole random range", () => {
    for (const last of PRIVATE_PERSONA_IDS) {
      for (const r of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 0.999999]) {
        const next = pickPrivatePersona(last, () => r);
        expect(next).not.toBe(last);
        expect(PRIVATE_PERSONA_IDS).toContain(next);
      }
    }
  });

  it("reaches every other persona, and any persona when there is no last one", () => {
    const others = PRIVATE_PERSONA_IDS.length - 1;
    const seen = new Set(Array.from({ length: others }, (_, i) => pickPrivatePersona("club", () => (i + 0.5) / others)));
    expect(seen).toEqual(new Set(PRIVATE_PERSONA_IDS.filter((id) => id !== "club")));
    expect(pickPrivatePersona(null, () => 0)).toBe(PRIVATE_PERSONA_IDS[0]);
  });

  it("chains: each new private chat differs from the one before", () => {
    let last = startPrivatePersona();
    for (let i = 0; i < 40; i++) {
      endPrivatePersona();
      const next = startPrivatePersona();
      expect(next).not.toBe(last);
      last = next;
    }
  });

  it("resumes the open chat's persona and keeps working when storage is blocked", () => {
    const first = startPrivatePersona();
    expect(resumePrivatePersona()).toBe(first);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(resumePrivatePersona()).toBe(first);
    endPrivatePersona();
    expect(startPrivatePersona()).not.toBe(first);
  });

  it("reads a tampered stored value as none", () => {
    window.sessionStorage.setItem("magenticx.privatePersona", JSON.stringify({ persona: "<script>", open: true }));
    expect(PRIVATE_PERSONA_IDS).toContain(resumePrivatePersona());
  });
});

describe("quotes", () => {
  it("says every line once before any repeats, and an act's own line takes its turn", () => {
    const quotes = PRIVATE_PERSONAS.consigliere.quotes;
    let bag: string[] = [];
    const said: string[] = [];
    for (let i = 0; i < quotes.length; i++) {
      const drawn = drawQuote(bag, quotes);
      bag = drawn.bag;
      said.push(drawn.line!);
    }
    expect(new Set(said)).toEqual(new Set(quotes));

    const paired = drawQuote([], quotes, "personaLines.sayNoMore");
    expect(paired.line).toBe("personaLines.sayNoMore");
    expect(paired.bag).not.toContain("personaLines.sayNoMore");
  });

  it("has seven personas, the Don and the Masked Incognito among them", () => {
    expect([...PRIVATE_PERSONA_IDS].sort()).toEqual(["club", "consigliere", "don", "informant", "lookout", "masked", "phantom"]);
  });

  it("gives every persona at least twelve short lines of its own and three arrival lines", () => {
    const owner = new Map<string, string>();
    for (const persona of Object.values(PRIVATE_PERSONAS)) {
      expect(persona.quotes.length).toBeGreaterThanOrEqual(12);
      expect(persona.arrivals.length).toBe(3);
      expect(new Set(persona.quotes).size).toBe(persona.quotes.length);
      for (const line of [...persona.quotes, ...persona.arrivals]) {
        expect(owner.get(line) ?? persona.id, line).toBe(persona.id);
        owner.set(line, persona.id);
        expect(i18n.t(`chat:${line as PersonaLineKey}`).split(/\s+/).length).toBeLessThanOrEqual(6);
      }
    }
  });
});

describe("usePrivatePersona", () => {
  it("is null outside private mode", () => {
    const { result } = renderHook(() => usePrivatePersona(false));
    expect(result.current).toBeNull();
  });

  it("keeps the chat's persona across re-renders and remounts, and picks a new one for the next chat", () => {
    const first = renderHook(({ on }) => usePrivatePersona(on), { initialProps: { on: false } });
    first.rerender({ on: true });
    const persona = first.result.current;
    expect(persona).not.toBeNull();
    first.rerender({ on: true });
    expect(first.result.current).toBe(persona);

    // The composer remounts over the same private chat.
    first.unmount();
    const again = renderHook(({ on }) => usePrivatePersona(on), { initialProps: { on: true } });
    expect(again.result.current).toBe(persona);

    // Private off ends the chat; on again starts a new one, with another persona.
    again.rerender({ on: false });
    expect(again.result.current).toBeNull();
    again.rerender({ on: true });
    expect(again.result.current).not.toBeNull();
    expect(again.result.current).not.toBe(persona);
  });
});

describe("usePersonaActing", () => {
  it("acts the entrance and whispers one of its arrival lines", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => usePersonaActing({ persona: "lookout", quiet: false }));
    expect(result.current.worn).toBe("lookout");
    act(() => vi.advanceTimersByTime(PERSONA_TIMING.entrance + PERSONA_TIMING.arrivalLine[0] + 10));
    expect(PRIVATE_PERSONAS.lookout.arrivals).toContain(result.current.line);
    expect(result.current.act).toBe("enter");
  });

  it("under reduced motion swaps the disguise in at once and never acts, glances or whispers", () => {
    motion.reduce = true;
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ persona }) => usePersonaActing({ persona, quiet: false }), {
      initialProps: { persona: "club" as const as "club" | "phantom" },
    });
    expect(result.current.worn).toBe("club");
    act(() => vi.advanceTimersByTime(30_000));
    expect(result.current.act).toBeNull();
    expect(result.current.line).toBeNull();
    expect(result.current.glance).toBeNull();
    rerender({ persona: "phantom" });
    expect(result.current.worn).toBe("phantom");
    expect(result.current.beat).toBe(0);
  });
});

describe("outside private mode", () => {
  const refs = () => ({ headlineRef: { current: null }, composerRef: { current: null } });

  it("the greeting pet renders no disguise, no persona channels and no whisper", () => {
    const { container } = render(<GreetingPet busy={false} typing={false} {...refs()} className="size-36" />);
    expect(container.querySelector(".companion")).not.toBeNull();
    expect(container.querySelector(".companion-overlay")).toBeNull();
    expect(container.querySelector("[data-persona]")).toBeNull();
    expect(container.querySelector("[data-persona-face]")).toBeNull();
  });

  it("a companion without an overlay is unchanged, one with it draws the slots", () => {
    const plain = render(<Companion size={120} />);
    expect(plain.container.querySelector(".companion-overlay")).toBeNull();
    const dressed = render(
      <Companion size={120} overlay={{ under: <g data-testid="under" />, face: <g data-testid="face" />, body: <g data-testid="body" /> }} />,
    );
    expect(dressed.container.querySelectorAll(".companion-overlay")).toHaveLength(2);
    expect(dressed.container.querySelector(".companion-face [data-testid='face']")).not.toBeNull();
  });

  it("in a private chat the greeting pet wears the persona", () => {
    const { container } = render(<GreetingPet busy={false} typing={false} {...refs()} persona="informant" className="size-36" />);
    expect(container.querySelector("[data-persona='informant']")).not.toBeNull();
    expect(container.querySelectorAll(".companion-overlay").length).toBeGreaterThan(0);
  });

  it("introduces itself when it appears and when hovered, never while it is disguised", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ quiet }) => usePetName(quiet), { initialProps: { quiet: false } });
    const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
    const hello = `Hi, I'm ${PET_NAME}!`;
    expect(result.current.line).toBeNull();
    wait(1000);
    expect(result.current.line).toBe(hello);
    wait(4000);
    expect(result.current.line).toBeNull();
    act(() => result.current.handlers.onPointerEnter());
    wait(9000);
    expect(result.current.line).toBe(hello);
    rerender({ quiet: true });
    expect(result.current.line).toBeNull();
  });

  it("the greeting pet shows it beside its head", () => {
    vi.useFakeTimers();
    const { queryByText } = render(<GreetingPet busy={false} typing={false} {...refs()} named />);
    act(() => void vi.advanceTimersByTime(1000));
    expect(queryByText(`Hi, I'm ${PET_NAME}!`)).not.toBeNull();
  });
});
