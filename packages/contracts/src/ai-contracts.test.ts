import type { AiOptions, AiPair, AiTestInput, AiTestResult, Result } from "./index";

// AC-1 — AiPair requires provider and modelId as strings.
const pair: AiPair = { provider: "alpha", modelId: "one" };
// @ts-expect-error AiPair requires modelId.
const pairWithoutModelId: AiPair = { provider: "alpha" };

// AC-3 — AiOptions is carried by the unchanged generic Result envelope.
const optionsResult: Result<AiOptions> = {
  ret: 0,
  data: { pairs: [{ provider: "alpha", modelId: "one" }], prompt: "Reply with OK" },
};
// @ts-expect-error AiOptions requires the fixed prompt literal.
const optionsWithOtherPrompt: AiOptions = { pairs: [pair], prompt: "Write" };

// AC-4 — The probe input has one pair and the fixed prompt.
const testInput: AiTestInput = { provider: "alpha", modelId: "one", prompt: "Reply with OK" };
// @ts-expect-error AiTestInput requires the fixed prompt literal.
const testInputWithOtherPrompt: AiTestInput = { provider: "alpha", modelId: "one", prompt: "Write" };

// AC-6 — Successful probe results have connected:true.
const testResult: Result<AiTestResult> = { ret: 0, data: { connected: true } };
// @ts-expect-error AiTestResult.connected is the literal true.
const disconnected: AiTestResult = { connected: false };

// AC-8 — Result<T> retains numeric ret and generic data.
const stringResult: Result<string> = { ret: 7, data: "synthetic" };

void [pair, pairWithoutModelId, optionsResult, optionsWithOtherPrompt, testInput, testInputWithOtherPrompt, testResult, disconnected, stringResult];
