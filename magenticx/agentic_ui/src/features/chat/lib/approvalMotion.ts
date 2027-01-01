/**
 * The approval card's easing: a quick start that settles softly, shared by the
 * card's entrance and a row's panel opening and closing.
 */
export const APPROVAL_EASE = [0.22, 1, 0.36, 1] as const;

/** The answered ask folding to its receipt: how far it glides (px) while it fades, and for how long. */
export const APPROVAL_FOLD = { glide: 8, seconds: 0.2 } as const;
