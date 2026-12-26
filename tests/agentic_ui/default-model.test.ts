/**
 * What everything new starts on: the model the bridge marked (Claude when the
 * user's Anthropic is on), for a new agent, the agent templates and an LLM step.
 */
import { describe, expect, it } from "vitest";

import { modelOptionsOf } from "@/features/agents/lib/modelAvailability";
import { withDefaultModel } from "@/features/workflows/lib/builder/draft";
import { defaultModelSpec } from "@/shared/lib/providers";
import { ProviderModelSchema } from "@/shared/lib/schemas";

const model = (spec: string, isDefault = false) => ProviderModelSchema.parse({ spec, name: spec, default: isDefault });
const openai = { id: "openai", name: "OpenAI", models: [model("openai:gpt-6"), model("openai:gpt-5")] };
const claude = { id: "anthropic", name: "Anthropic", models: [model("anthropic:opus"), model("anthropic:haiku", true)] };
const node = (kind: string, config: Record<string, unknown> = {}) => ({
  id: "n",
  kind,
  label: null,
  config,
  position: { x: 0, y: 0 },
});

describe("the default model", () => {
  it("is the one the bridge marked, else the first, else none", () => {
    expect(defaultModelSpec([openai, claude])).toBe("anthropic:haiku");
    expect(defaultModelSpec([openai])).toBe("openai:gpt-6");
    expect(defaultModelSpec([])).toBe("");
  });

  it("is the only option marked default", () => {
    expect(modelOptionsOf([openai, claude]).filter((option) => option.default).map((option) => option.id)).toEqual([
      "anthropic:haiku",
    ]);
  });

  it("goes into an LLM step that names none, and nowhere else", () => {
    expect(withDefaultModel(node("llm"), "anthropic:haiku").config).toEqual({ model: "anthropic:haiku" });
    expect(withDefaultModel(node("llm", { model: "openai:gpt-6" }), "anthropic:haiku").config).toEqual({
      model: "openai:gpt-6",
    });
    expect(withDefaultModel(node("fetch"), "anthropic:haiku").config).toEqual({});
    expect(withDefaultModel(node("llm"), "").config).toEqual({});
  });
});
