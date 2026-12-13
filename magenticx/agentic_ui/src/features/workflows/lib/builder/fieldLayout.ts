import { createContext } from "react";

/**
 * How the builder's field chrome (`FieldShell`'s `Field`) lays itself out:
 * `stack` is the compact form (a small muted label over the control); `row`
 * is a row of the panel pattern (Option A, `shared/ui/panel` `Row`): padded
 * to sit in a `Group`, its title in the row's type. The step wizard's
 * `SchemaForm` sets `row`; everything else keeps `stack`.
 */
export type FieldLayout = "stack" | "row";

export const FieldLayoutContext = createContext<FieldLayout>("stack");
