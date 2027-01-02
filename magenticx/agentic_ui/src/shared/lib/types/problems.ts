// ------------------------------------------------------
// Problems with the product, as people report them
// ------------------------------------------------------

/** What a report sends: the words, what the browser says of itself, and a picture (base64). */
export type ProblemReportPayload = {
  words: string;
  version: string;
  device: string;
  picture: { name: string; mime: string; data: string } | null;
};
