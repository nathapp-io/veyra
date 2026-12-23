import type { AiSuggestionInput, AiSuggestions, Result } from "./index";

// AC-1 — topic suggestion requests accept the documented shape.
const topic: AiSuggestionInput = { provider: "alpha", modelId: "one", kind: "topic", query: "Photography", prompt: "Suggest topic ideas as a JSON array of strings. Input: Photography" };

// AC-2 — source and claim are the other supported suggestion kinds.
const source: AiSuggestionInput = { provider: "alpha", modelId: "one", kind: "source", query: "Lens", prompt: "Suggest source ideas as a JSON array of strings. Input: Lens" };
const claim: AiSuggestionInput = { provider: "alpha", modelId: "one", kind: "claim", query: "Lens", prompt: "Suggest claim ideas as a JSON array of strings. Input: Lens" };

// AC-3 — post is not a suggestion kind.
// @ts-expect-error Suggestion kind is restricted to topic, source or claim.
const post: AiSuggestionInput = { provider: "alpha", modelId: "one", kind: "post", query: "Photography", prompt: "Suggest post ideas" };

// AC-4 — each request field is required.
// @ts-expect-error provider is required.
const missingProvider: AiSuggestionInput = { modelId: "one", kind: "topic", query: "Photography", prompt: "Suggest topic ideas" };
// @ts-expect-error modelId is required.
const missingModelId: AiSuggestionInput = { provider: "alpha", kind: "topic", query: "Photography", prompt: "Suggest topic ideas" };
// @ts-expect-error kind is required.
const missingKind: AiSuggestionInput = { provider: "alpha", modelId: "one", query: "Photography", prompt: "Suggest topic ideas" };
// @ts-expect-error query is required.
const missingQuery: AiSuggestionInput = { provider: "alpha", modelId: "one", kind: "topic", prompt: "Suggest topic ideas" };
// @ts-expect-error prompt is required.
const missingPrompt: AiSuggestionInput = { provider: "alpha", modelId: "one", kind: "topic", query: "Photography" };

// AC-5 — all textual request fields reject non-string values.
// @ts-expect-error provider must be a string.
const numericProvider: AiSuggestionInput = { provider: 1, modelId: "one", kind: "topic", query: "Photography", prompt: "Suggest topic ideas" };
// @ts-expect-error modelId must be a string.
const numericModelId: AiSuggestionInput = { provider: "alpha", modelId: 1, kind: "topic", query: "Photography", prompt: "Suggest topic ideas" };
// @ts-expect-error query must be a string.
const numericQuery: AiSuggestionInput = { provider: "alpha", modelId: "one", kind: "topic", query: 1, prompt: "Suggest topic ideas" };
// @ts-expect-error prompt must be a string.
const numericPrompt: AiSuggestionInput = { provider: "alpha", modelId: "one", kind: "topic", query: "Photography", prompt: 1 };

// AC-6 — the existing Result envelope carries suggestion items.
const result: Result<AiSuggestions> = { ret: 0, data: { items: ["Camera"] } };

// AC-7 — items are strings, not numbers.
// @ts-expect-error AiSuggestions.items only accepts strings.
const numericItems: AiSuggestions = { items: [1] };

void [topic, source, claim, post, missingProvider, missingModelId, missingKind, missingQuery, missingPrompt, numericProvider, numericModelId, numericQuery, numericPrompt, result, numericItems];
