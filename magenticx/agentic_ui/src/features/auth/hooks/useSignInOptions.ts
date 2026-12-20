import { useEffect, useState } from "react";

import { getAuthConfig } from "@/shared/lib/api";
import { signInOptions, type SignInOption } from "@/features/auth/lib/signInOptions";

/**
 * The sign-in page's buttons, from the bridge's public `/auth/config`.
 *
 * `options` is null while the answer is on its way, so the page can hold a
 * placeholder instead of showing one provider and swapping it for another.
 * A failed request falls back to the page's original Microsoft button (see
 * `signInOptions`): the sign-in itself then tells the user what is wrong.
 */
export function useSignInOptions(): { options: SignInOption[] | null } {
  const [options, setOptions] = useState<SignInOption[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    getAuthConfig()
      .then((config) => {
        if (!cancelled) setOptions(signInOptions(config));
      })
      .catch(() => {
        if (!cancelled) setOptions(signInOptions(null));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { options };
}
