import { providerOfSpec } from "@/shared/lib/providers";

/**
 * The provider a usage row's model belongs to, for its logo. Usage records
 * the bare model name the provider reported ("gpt-6-luna", "claude-haiku-5-5"),
 * not a spec, so the family is read from the name; a spec ("openai:…") or an
 * endpoint is read as one. Anything else gets the neutral server mark.
 */
export function providerOfUsageModel(model: string): string {
  if (model.includes(":")) return providerOfSpec(model);
  const name = model.toLowerCase();
  if (/^(gpt|o\d|chatgpt|text-embedding|whisper|tts|dall-e)/.test(name)) return "openai";
  if (name.startsWith("claude")) return "anthropic";
  if (name.startsWith("gemini") || name.startsWith("gemma")) return "google";
  if (name.startsWith("grok")) return "xai";
  return "endpoint";
}
