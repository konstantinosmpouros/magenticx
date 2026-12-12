/**
 * A tool call's arguments while they still stream: the TOOL_CALL_ARGS deltas
 * of a call concatenate into its arguments' JSON, cut anywhere until the model
 * finished writing it. Shared by the chat's tool views (live title, file pane,
 * diff, argument rows) and the canvas's "agent is writing here".
 */

/**
 * Arguments that are still streaming (`{"file_path": "…", "content": "…`),
 * read leniently key by key: a value without its closing quote is the text so
 * far. `closed` names the values that are complete. The step shows these as
 * words ("Writing summary.md…") and as its live view, never as JSON. Only
 * string values are read; anything else waits for the complete arguments.
 */
export function partialToolArgs(argsText: string): { values: Record<string, string>; closed: Set<string> } {
  const values: Record<string, string> = {};
  const closed = new Set<string>();
  const pair = /"([A-Za-z_][A-Za-z0-9_-]*)"\s*:\s*"((?:\\.|[^"\\])*)(\\?)("?)/g;
  for (let match = pair.exec(argsText); match; match = pair.exec(argsText)) {
    const [, key, raw, , quote] = match;
    let text: string;
    try {
      text = JSON.parse(`"${raw}"`) as string;
    } catch {
      // An escape cut in half at the end of the stream.
      text = raw.replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
    values[key] = text;
    if (quote) closed.add(key);
  }
  return { values, closed };
}
