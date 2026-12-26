/**
 * Who there is to choose from: small furry ones, nine shapes in sixteen coats. Each is a name, a shape and
 * a coat; the body is grown from these in code (body.ts, fur.ts), so there is no model file to fetch.
 * The colours are theirs (artwork), not the theme's.
 */
export const SHAPES = [
  "cloud",
  "heart",
  "clover",
  "tulip",
  "drop",
  "mag",
  "petal",
  "pad",
  "peak",
] as const;
export type ShapeId = (typeof SHAPES)[number];

/** The fur by the feet, in the middle and at the crown, and the light in the eyes. */
export type Coat = { low: string; mid: string; high: string; eye: string; dark?: boolean };

export const COATS = {
  aurora: { low: "#3f7cff", mid: "#8a7bff", high: "#f0b0ff", eye: "#4fd8ff" },
  sky: { low: "#1f7fe0", mid: "#4fb0ff", high: "#bfe9ff", eye: "#7fd4ff" },
  ink: { low: "#141c4a", mid: "#2b3a8c", high: "#6f86e8", eye: "#8fb2ff", dark: true },
  violet: { low: "#7650e6", mid: "#a883fa", high: "#d6baff", eye: "#c39bff" },
  rose: { low: "#d4427f", mid: "#f77fae", high: "#ffd0dd", eye: "#ff9ac2" },
  berry: { low: "#7c1c56", mid: "#b8387f", high: "#f08abf", eye: "#ff8ecb" },
  coral: { low: "#f0664c", mid: "#ff9778", high: "#ffcaa8", eye: "#ffa07a" },
  sun: { low: "#ee9410", mid: "#ffc035", high: "#fff0a6", eye: "#ffcf5a" },
  lime: { low: "#5b9f1f", mid: "#93d13f", high: "#e0f7a0", eye: "#b6ea62" },
  mint: { low: "#2fb596", mid: "#74dfc1", high: "#c4f7e2", eye: "#7deecb" },
  teal: { low: "#12808f", mid: "#2fb3bf", high: "#7fe3e2", eye: "#5fe0e0" },
  snow: { low: "#a9b6d8", mid: "#dde4f5", high: "#ffffff", eye: "#8fb4ff" },
  smoke: { low: "#23252f", mid: "#474b5c", high: "#8f96ad", eye: "#ffc56b", dark: true },
  cocoa: { low: "#5a2f20", mid: "#935439", high: "#dba27c", eye: "#ffb67a" },
  peach: { low: "#ea8157", mid: "#ffb48c", high: "#ffe6d2", eye: "#ffb48c" },
  dusk: { low: "#4b3fae", mid: "#d066b4", high: "#ffc08a", eye: "#ffb0d8" },
} satisfies Record<string, Coat>;

export const CHARACTERS = [
  "auri",
  "lio",
  "rodi",
  "asti",
  "gala",
  "pino",
  "flam",
  "neri",
  "vio",
  "dili",
  "petri",
  "chio",
  "moso",
  "rozi",
  "thal",
  "menta",
  "vissi",
  "levi",
  "koko",
  "nyx",
  "kapno",
  "lina",
  "lachi",
  "veri",
] as const;
export type CharacterId = (typeof CHARACTERS)[number];

export const FLUFFS: Record<CharacterId, { shape: ShapeId; coat: keyof typeof COATS }> = {
  auri: { shape: "cloud", coat: "aurora" },
  lio: { shape: "drop", coat: "sun" },
  rodi: { shape: "mag", coat: "peach" },
  asti: { shape: "petal", coat: "rose" },
  gala: { shape: "pad", coat: "sky" },
  pino: { shape: "peak", coat: "mint" },
  flam: { shape: "heart", coat: "coral" },
  neri: { shape: "drop", coat: "sky" },
  vio: { shape: "mag", coat: "violet" },
  dili: { shape: "petal", coat: "dusk" },
  petri: { shape: "pad", coat: "smoke" },
  chio: { shape: "peak", coat: "snow" },
  moso: { shape: "clover", coat: "lime" },
  rozi: { shape: "drop", coat: "rose" },
  thal: { shape: "mag", coat: "teal" },
  menta: { shape: "petal", coat: "mint" },
  vissi: { shape: "pad", coat: "berry" },
  levi: { shape: "peak", coat: "violet" },
  koko: { shape: "tulip", coat: "cocoa" },
  nyx: { shape: "drop", coat: "ink" },
  kapno: { shape: "mag", coat: "smoke" },
  lina: { shape: "petal", coat: "sun" },
  lachi: { shape: "pad", coat: "lime" },
  veri: { shape: "peak", coat: "peach" },
};
