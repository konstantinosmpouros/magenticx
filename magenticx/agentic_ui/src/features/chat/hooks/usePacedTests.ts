import { useEffect, useRef, useState } from "react";

import type { WorkflowBuildBlock } from "@/shared/lib/types";

type Tests = NonNullable<WorkflowBuildBlock["tests"]>;
type Pace = {
  /** The tests as last taken in. */
  seen: Tests;
  /** The step that is lit, and those to light after it. */
  lit: string | null;
  next: string[];
};

/** A tested step stays lit at least this long: many a test is over before it could be seen. */
export const LIT_MS = 400;
const NONE: Tests = {};

const settled = (tests: Tests): Pace => ({ seen: tests, lit: null, next: [] });

/** The pace with the tests that started or ended since: each step that changed is lit in its turn. */
function take({ seen, lit, next }: Pace, tests: Tests): Pace {
  const fresh = Object.keys(tests).filter((id) => tests[id] !== seen[id] && id !== lit && !next.includes(id));
  const [first = null, ...rest] = [...(lit === null ? [] : [lit]), ...next, ...fresh];
  return { seen: tests, lit: first, next: rest };
}

/**
 * The tests of a build's steps as its card shows them: one step lit at a time,
 * each long enough to be seen, then how it went. Only while the build goes
 * (`paced`): an answer read later, the approval and the end never wait for it.
 */
export function usePacedTests(given: WorkflowBuildBlock["tests"], paced: boolean): Tests {
  const tests = given ?? NONE;
  // What had ended before the card was there is simply shown.
  const [pace, setPace] = useState(() =>
    take(settled(Object.fromEntries(Object.entries(tests).filter(([, status]) => status !== "running"))), tests),
  );
  let now = pace;
  if (!paced) now = pace.seen === tests && pace.lit === null ? pace : settled(tests);
  else if (pace.seen !== tests) now = take(pace, tests);
  if (now !== pace) setPace(now);

  const { lit, next } = now;
  const over = lit !== null && tests[lit] !== "running";
  const since = useRef(0);
  useEffect(() => {
    since.current = performance.now();
  }, [lit]);
  useEffect(() => {
    if (!over) return;
    const timer = window.setTimeout(
      () => setPace((one) => (one.lit === lit ? { ...one, lit: one.next[0] ?? null, next: one.next.slice(1) } : one)),
      Math.max(0, LIT_MS - (performance.now() - since.current)),
    );
    return () => window.clearTimeout(timer);
  }, [lit, over]);

  if (lit === null) return tests;
  return Object.fromEntries(
    Object.entries(tests).flatMap(([id, status]) => (next.includes(id) ? [] : [[id, id === lit ? "running" : status]])),
  );
}
