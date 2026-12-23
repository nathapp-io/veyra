import type { AiDraftPost, AiDraftPostInput, AiPair, Result } from "./index";

// AC-1 — the barrel accepts all required writing input fields.
const input: AiDraftPostInput = {
  provider: "alpha",
  modelId: "one",
  topicId: "topic-1",
  snapshotId: "snapshot-1",
  prompt: "Write one short post.",
};

// AC-2 — a writing request is also a configured AI pair.
const pair: AiPair = input;

// AC-3 — every writing input field is required.
// @ts-expect-error provider is required.
const missingProvider: AiDraftPostInput = { modelId: "one", topicId: "topic-1", snapshotId: "snapshot-1", prompt: "Write." };
// @ts-expect-error modelId is required.
const missingModelId: AiDraftPostInput = { provider: "alpha", topicId: "topic-1", snapshotId: "snapshot-1", prompt: "Write." };
// @ts-expect-error topicId is required.
const missingTopicId: AiDraftPostInput = { provider: "alpha", modelId: "one", snapshotId: "snapshot-1", prompt: "Write." };
// @ts-expect-error snapshotId is required.
const missingSnapshotId: AiDraftPostInput = { provider: "alpha", modelId: "one", topicId: "topic-1", prompt: "Write." };
// @ts-expect-error prompt is required.
const missingPrompt: AiDraftPostInput = { provider: "alpha", modelId: "one", topicId: "topic-1", snapshotId: "snapshot-1" };

// AC-4 — every writing input field is a string.
// @ts-expect-error provider must be a string.
const numericProvider: AiDraftPostInput = { provider: 1, modelId: "one", topicId: "topic-1", snapshotId: "snapshot-1", prompt: "Write." };
// @ts-expect-error modelId must be a string.
const numericModelId: AiDraftPostInput = { provider: "alpha", modelId: 1, topicId: "topic-1", snapshotId: "snapshot-1", prompt: "Write." };
// @ts-expect-error topicId must be a string.
const numericTopicId: AiDraftPostInput = { provider: "alpha", modelId: "one", topicId: 1, snapshotId: "snapshot-1", prompt: "Write." };
// @ts-expect-error snapshotId must be a string.
const numericSnapshotId: AiDraftPostInput = { provider: "alpha", modelId: "one", topicId: "topic-1", snapshotId: 1, prompt: "Write." };
// @ts-expect-error prompt must be a string.
const numericPrompt: AiDraftPostInput = { provider: "alpha", modelId: "one", topicId: "topic-1", snapshotId: "snapshot-1", prompt: 1 };

// AC-5 — the writing response uses the standard Result envelope.
const result: Result<AiDraftPost> = { ret: 0, data: { text: "Draft" } };

// AC-6 — draft text is required and textual.
// @ts-expect-error text is required.
const missingText: AiDraftPost = {};
// @ts-expect-error text must be a string.
const numericText: AiDraftPost = { text: 1 };

void [input, pair, missingProvider, missingModelId, missingTopicId, missingSnapshotId, missingPrompt, numericProvider, numericModelId, numericTopicId, numericSnapshotId, numericPrompt, result, missingText, numericText];
