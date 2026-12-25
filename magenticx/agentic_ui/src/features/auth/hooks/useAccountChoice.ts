import { useCallback, useEffect, useState } from "react";

import { answerAccountChoice, getAccountChoice, type AccountChoiceAnswer } from "@/shared/lib/api";
import type { AccountChoice } from "@/shared/lib/types";

/** Drop `choice` from the address, so a refresh does not ask again. */
function forgetChoice() {
  const params = new URLSearchParams(window.location.search);
  params.delete("choice");
  const rest = params.toString();
  window.history.replaceState({}, "", rest ? `${window.location.pathname}?${rest}` : window.location.pathname);
}

/**
 * The question a sign-in stopped at (`/login?choice=<id>`): an account is already
 * open at the provider, and the person says whether to use it.
 *
 * `asking` holds from the first render until the question is closed. `choice` is
 * null while it loads. One that was answered or has expired (the browser's Back
 * button) closes by itself and leaves the ordinary sign-in page.
 */
export function useAccountChoice(enabled: boolean) {
  const [id, setId] = useState(() =>
    enabled ? new URLSearchParams(window.location.search).get("choice") : null,
  );
  const [choice, setChoice] = useState<AccountChoice | null>(null);
  const [answered, setAnswered] = useState<AccountChoiceAnswer | null>(null);

  const close = useCallback(() => {
    forgetChoice();
    setId(null);
    setChoice(null);
  }, []);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    getAccountChoice(id)
      .then((loaded) => {
        if (!cancelled) setChoice(loaded);
      })
      .catch(() => {
        if (!cancelled) close();
      });
    return () => {
      cancelled = true;
    };
  }, [id, close]);

  // Back from the provider to this page as it was left: the question is answered.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setAnswered(null);
      close();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [close]);

  const answer = (account: AccountChoiceAnswer) => {
    if (!id || !choice || answered) return;
    if (account === "cancel" && choice.startedHere) {
      close();
      return;
    }
    setAnswered(account);
    answerAccountChoice(id, account);
  };

  return { asking: id !== null, choice, answered, answer };
}
