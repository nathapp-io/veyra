import type {
  AiPair, PreviewBoard, StudioBlock, StudioBrief, StudioCandidate, StudioCitation,
  StudioNextAction, StudioPrepare, TopicInput,
} from "@veyra/contracts";
import type { AiService } from "./ai.service";
import { createAiClient } from "./ai-gateway";
import { decodeNarrationBoard, STORYBOARD_PREFIX } from "../topics/narration-view";

export type WritingStage = "evidence" | "brief" | "post" | "storyboard";
type FactualBlock = Extract<StudioBlock, { kind: "factual" }>;
type CandidateMetadata = Pick<StudioCandidate, "id" | "runId" | "version" | "inputDigest" | "dependencies">;
export interface StudioEvidence {
  assertions: StudioBlock[];
  citations: StudioCitation[];
}
export interface StudioWritingInput {
  /** Frozen receipt from consumeConsent, never rebuilt from current topic data. */
  preparation: StudioPrepare;
  stage: WritingStage;
  metadata: CandidateMetadata;
  intermediate: {
    evidence?: StudioEvidence;
    brief?: Extract<StudioCandidate, { output: "Brief" }>;
    post?: Extract<StudioCandidate, { output: "Post" }>;
  };
  /** Trusted topic claim IDs, supplied locally by the runner, never by the model. */
  claimExcerptIds?: readonly string[];
}
export interface StudioCompletionRequest extends AiPair { prompt: string }
/** Unknown at the provider boundary; validated before even parsing the JSON text. */
export type StudioCompletion = (request: StudioCompletionRequest) => Promise<unknown>;
export type StudioWritingReason =
  | "invalid-input" | "completion-unavailable" | "tool-request" | "response-limit" | "malformed-output"
  | "unknown-citation" | "quote-not-found" | "source-decision" | "ungrounded"
  | "comparison-definitions" | "comparison-example" | "storyboard-invalid" | "storyboard-limit" | "storyboard-ending" | "post-limit";
export type StudioWritingResult =
  | { state: "done"; evidence: StudioEvidence; candidate: StudioCandidate | null }
  | { state: "blocked"; reason: StudioWritingReason; nextAction: StudioNextAction; citations: StudioCitation[] };

/** Included in numbered preparation templates, NOT silently added at dispatch. */
export function studioWritingShape(stage: WritingStage, format: TopicInput["format"]): string {
  const common = '"citations":[{"id":"c1","excerptId":"selected excerpt id","quote":"verbatim substring"}],"conflicts":[{"citations":["c1","c2"],"reason":"incompatible evidence"}],"comparison":null';
  const payload = stage === "evidence" ? '"assertions":[BLOCK]' : stage === "brief" ?
    '"brief":{"audience":"...","question":"...","answer":"exact evidence block text","example":"exact evidence block text","evidence":[BLOCK]}' : stage === "post" ?
      '"blocks":[BLOCK],"short":[BLOCK]' :
      '"storyboard":{"style":"selected style","scenes":[{"seconds":4,"line":"...","caption":"...","note":"..."}]},"sceneCitations":[["c1"],["c1"],["c1"],["c1"],["c1"]]' + (format === "Both" ? "" : ',"short":[BLOCK]');
  return ` JSON shape (exact keys, no Markdown fences): {${common},${payload}}. BLOCK is {"kind":"factual","text":"one grounded paragraph","citations":["c1"]}; every paragraph, including short copy, needs a cited premise. Do not label factual text plain. Use only selected excerpts; quotes must be exact. Return conflicts rather than resolving contradictory sources. ${stage === "post" ? " The standalone Post, its blocks joined by one blank line, must stay within 4000 code points." : ""} For comparisons replace comparison:null with {"items":["each named item"],"definitions":[{"item":"name","block":BLOCK}],"example":"one shared example","outcomes":[{"item":"name","example":"same shared example","block":BLOCK}]}. Include every topic-named item, one definition and contrasting outcome per item; include these in the actual brief/copy, not just metadata. No tools or extra fields. For storyboard return exactly five scenes in Hook, Setup, Change, Result, Takeaway order; concatenated spoken lines separated by one space must equal the short copy, including the full ending. Both must omit short and reuse the supplied Post short unchanged. Never silently change style or truncate a board.`;
}

class InvalidWriting extends Error {
  constructor(readonly reason: StudioWritingReason) { super(reason); }
}
function invalid(reason: StudioWritingReason): never { throw new InvalidWriting(reason); }
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && !value.includes("\0") && value.isWellFormed();
function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!record(value) || Object.keys(value).length !== keys.length || !keys.every(k => Object.hasOwn(value, k))) invalid("malformed-output");
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length === 0) invalid("ungrounded");
  return value;
}
function refs(value: unknown, citations: StudioCitation[]): [string, ...string[]] {
  const items = list(value);
  if (!items.every(text)) invalid("unknown-citation");
  const ids = items as string[];
  if (new Set(ids).size !== ids.length || ids.some(id => !citations.some(c => c.id === id))) invalid("unknown-citation");
  return ids as [string, ...string[]];
}
function block(value: unknown, citations: StudioCitation[]): FactualBlock {
  // Fail closed: generated prose may not evade grounding by claiming to be plain.
  if (!record(value) || value.kind !== "factual" || !text(value.text)) invalid("ungrounded");
  exact(value, ["kind", "text", "citations"]);
  return { kind: "factual", text: value.text as string, citations: refs(value.citations, citations) };
}
const blocks = (value: unknown, citations: StudioCitation[]) => list(value).map(item => block(item, citations));
const copy = (value: FactualBlock[]) => value.map(b => b.text).join(" ");

function resolveCitations(value: unknown, input: StudioWritingInput): StudioCitation[] {
  if (!Array.isArray(value)) invalid("malformed-output");
  const seen = new Set<string>();
  return value.map(item => {
    exact(item, ["id", "excerptId", "quote"]);
    if (!text(item.id) || !text(item.excerptId) || !text(item.quote) || seen.has(item.id)) invalid("malformed-output");
    seen.add(item.id);
    const excerpt = input.preparation.excerpts.find(e => e.id === item.excerptId);
    if (!excerpt) invalid("unknown-citation");
    if (!excerpt.text.includes(item.quote)) invalid("quote-not-found");
    return { id: item.id, excerptId: excerpt.id, claimId: input.claimExcerptIds?.includes(excerpt.id) ? excerpt.id : null,
      title: excerpt.title, citation: excerpt.citation, quote: item.quote };
  });
}

/** Explicit title lists constrain the model too: it cannot drop the third item. */
function namedItems(title: string): string[] {
  if (!/^compare\s+/i.test(title) && !/\s(?:vs\.?|versus)\s/i.test(title)) return [];
  const subject = title.replace(/^compare\s+/i, "").replace(/[?.!]$/, "").replace(/,\s+and\s+/gi, ", ");
  const items = subject.split(/\s+(?:vs\.?|versus|and)\s+|,\s*/i).map(s => s.trim()).filter(Boolean);
  return items.length > 1 ? items : [];
}
function comparisonBlocks(value: unknown, title: string, citations: StudioCitation[]): FactualBlock[] {
  const expected = namedItems(title);
  if (value === null) {
    if (expected.length) invalid("comparison-definitions");
    return [];
  }
  exact(value, ["items", "definitions", "example", "outcomes"]);
  if (!Array.isArray(value.items) || value.items.length < 2 || !value.items.every(text)) invalid("comparison-definitions");
  const items = value.items as string[];
  if (new Set(items).size !== items.length || expected.some(name => !items.includes(name))) invalid("comparison-definitions");
  if (!Array.isArray(value.definitions) || value.definitions.length !== items.length) invalid("comparison-definitions");
  const definitions = new Map<string, FactualBlock>();
  for (const def of value.definitions) {
    exact(def, ["item", "block"]);
    if (!text(def.item) || !items.includes(def.item) || definitions.has(def.item)) invalid("comparison-definitions");
    definitions.set(def.item, block(def.block, citations));
  }
  if (!text(value.example) || !Array.isArray(value.outcomes) || value.outcomes.length !== items.length) invalid("comparison-example");
  const outcomes = new Map<string, FactualBlock>();
  for (const outcome of value.outcomes) {
    exact(outcome, ["item", "example", "block"]);
    if (!text(outcome.item) || !items.includes(outcome.item) || outcomes.has(outcome.item) || outcome.example !== value.example) invalid("comparison-example");
    outcomes.set(outcome.item, block(outcome.block, citations));
  }
  // Ignore the item names when comparing outcomes; merely changing the label
  // on otherwise identical text is not a contrasting outcome.
  const contrasts = [...outcomes].map(([name, b]) => b.text.replaceAll(name, "[item]"));
  if (new Set(contrasts).size < 2) invalid("comparison-example");
  return [...definitions.values(), ...outcomes.values()];
}

/** Whitelist every outgoing field, including nested intermediate text. */
function outgoing(input: StudioWritingInput): object {
  const { preparation: p, intermediate: i } = input;
  const projectBlock = (b: StudioBlock) => b.kind === "factual" ? { kind: b.kind, text: b.text, citations: b.citations } : { kind: b.kind, text: b.text };
  const projectCitation = ({ id, excerptId, claimId, title, citation, quote }: StudioCitation) => ({ id, excerptId, claimId, title, citation, quote });
  const brief = (b: StudioBrief) => ({ audience: b.audience, question: b.question, answer: b.answer, example: b.example, evidence: b.evidence.map(projectBlock) });
  const { title, format, style } = p.topic;
  const { voice, speed, style: preferenceStyle } = p.preferences;
  return {
    topic: { title, format, ...(style === undefined ? {} : { style }) },
    preferences: { ...(voice === undefined ? {} : { voice }), ...(speed === undefined ? {} : { speed }), ...(preferenceStyle === undefined ? {} : { style: preferenceStyle }) },
    excerpts: p.excerpts.map(({ id, title, citation, text }) => ({ id, title, citation, text })),
    intermediate: {
      ...(input.stage !== "evidence" && i.evidence ? { evidence: { assertions: i.evidence.assertions.map(projectBlock), citations: i.evidence.citations.map(projectCitation) } } : {}),
      ...((input.stage === "post" || input.stage === "storyboard") && i.brief ? { brief: { brief: brief(i.brief.brief), citations: i.brief.citations.map(projectCitation) } } : {}),
      ...(input.stage === "storyboard" && p.topic.format === "Both" && i.post ? { post: { blocks: i.post.blocks.map(projectBlock), short: i.post.short, citations: i.post.citations.map(projectCitation) } } : {}),
    },
    change: p.change === null ? null : { text: p.change.change.text, targets: p.change.change.targets },
  };
}
function blocked(reason: StudioWritingReason, citations: StudioCitation[] = []): StudioWritingResult {
  return { state: "blocked", reason, citations,
    nextAction: reason === "source-decision" ? { kind: "clarify", label: "Choose sources to resolve conflicting evidence" } :
      { kind: "revise", label: "Prepare a corrected writing request" } };
}

/**
 * Exactly one completion, no retries, tools, IO, approval or history writes.
 * The runner owns consent expiry, durable attempt accounting and lease fencing.
 * Successful candidates are append-only values for finishStep, not saved drafts.
 */
export async function writeStage(input: StudioWritingInput, complete: StudioCompletion): Promise<StudioWritingResult> {
  // Snapshot before dispatch so even a caller mutation during completion cannot
  // change citation validation, short copy, identity or dependency bytes.
  const frozen = structuredClone(input);
  const { preparation: p, stage } = frozen;
  const prompt = p.prompts.find(prompt => prompt.stage === stage);
  // A scoped preparation must disclose change text before consent. Never add
  // that disclosure here or dispatch a partially consented revision request.
  if (p.change !== null && !p.disclosure.inputs.includes("change-instructions")) return blocked("invalid-input");
  if (!p.provider || !prompt || (stage === "post" && p.topic.format === "Video") ||
      (stage === "storyboard" && (p.topic.format === "Post" || (p.topic.format === "Both" && !frozen.intermediate.post)))) return blocked("invalid-input");
  let response: unknown;
  try {
    response = await complete({ provider: p.provider.provider, modelId: p.provider.modelId, prompt: prompt.template + "\n\n" + JSON.stringify(outgoing(frozen)) });
  } catch {
    // May have been billed. Never retry here or leak SDK diagnostics.
    return blocked("completion-unavailable");
  }
  if (!record(response)) return blocked("malformed-output");
  if (hasTools(response) || response.stopReason === "tool_use" || response.stopReason === "toolUse") return blocked("tool-request");
  if (typeof response.text !== "string") return blocked("malformed-output");
  // Bound raw text, including padding, BEFORE JSON.parse or schema traversal.
  if (response.text.length > 16000) return blocked("response-limit");
  if (response.stopReason !== "stop" || !text(response.text)) return blocked("malformed-output");
  let parsed: unknown;
  try { parsed = JSON.parse(response.text); } catch { return blocked("malformed-output"); }
  let citations: StudioCitation[] = [];
  try {
    if (record(parsed) && hasTools(parsed)) invalid("tool-request");
    const payloadKeys = stage === "evidence" ? ["assertions"] : stage === "brief" ? ["brief"] : stage === "post" ? ["blocks", "short"] :
      ["storyboard", "sceneCitations", ...(p.topic.format === "Both" ? [] : ["short"])];
    exact(parsed, ["citations", "conflicts", "comparison", ...payloadKeys]);
    citations = resolveCitations(parsed.citations, frozen);
    if (!Array.isArray(parsed.conflicts)) invalid("malformed-output");
    for (const conflict of parsed.conflicts) {
      exact(conflict, ["citations", "reason"]);
      if (refs(conflict.citations, citations).length < 2 || !text(conflict.reason)) invalid("malformed-output");
    }
    if (parsed.conflicts.length) return blocked("source-decision", citations);
    const comparison = comparisonBlocks(parsed.comparison, p.topic.title, citations);
    const metadata: CandidateMetadata = { id: frozen.metadata.id, runId: frozen.metadata.runId, version: frozen.metadata.version,
      inputDigest: frozen.metadata.inputDigest, dependencies: [...frozen.metadata.dependencies] };
    let candidate: StudioCandidate | null = null;
    let assertions: FactualBlock[];
    if (stage === "evidence") {
      assertions = [...blocks(parsed.assertions, citations), ...comparison];
    } else if (stage === "brief") {
      exact(parsed.brief, ["audience", "question", "answer", "example", "evidence"]);
      const b = parsed.brief;
      if (!text(b.audience) || !text(b.question) || !text(b.answer) || !text(b.example)) invalid("malformed-output");
      assertions = blocks(b.evidence, citations);
      if (![b.answer, b.example].every(t => assertions.some(a => a.text === t))) invalid("ungrounded");
      assertions.push(...comparison);
      candidate = { ...metadata, shape: 2, output: "Brief", citations, brief: { audience: b.audience, question: b.question, answer: b.answer, example: b.example, evidence: assertions } };
    } else if (stage === "post") {
      const standalone = blocks(parsed.blocks, citations);
      const short = blocks(parsed.short, citations);
      // Promotion serializes the standalone blocks with one blank line between
      // them; the exact serialization must fit the 4000-code-point revision limit.
      if (Array.from(standalone.map(b => b.text).join("\n\n")).length > 4000) invalid("post-limit");
      assertions = [...standalone, ...short, ...comparison];
      candidate = { ...metadata, shape: 2, output: "Post", citations, blocks: standalone, short: copy(short), shortBlocks: short };
      if (comparison.some(b => !standalone.some(a => a.text.includes(b.text)))) invalid("comparison-example");
    } else {
      const serialized = STORYBOARD_PREFIX + JSON.stringify(parsed.storyboard);
      if (Array.from(serialized).length > 4000) invalid("storyboard-limit");
      const board = decodeNarrationBoard(serialized);
      if (!board || board.style !== p.topic.style || !Array.isArray(parsed.sceneCitations) || parsed.sceneCitations.length !== 5) invalid("storyboard-invalid");
      const sceneCitations = (parsed.sceneCitations as unknown[]).map(item => refs(item, citations));
      assertions = board.scenes.map((scene, index) => ({ kind: "factual", text: scene.line, citations: sceneCitations[index]! }));
      const shortCopy = p.topic.format === "Both" ? [] : blocks(parsed.short, citations);
      const short = p.topic.format === "Both" ? frozen.intermediate.post!.short : copy(shortCopy);
      // Both shares the Post short copy, so its typed references stay Post-local:
      // the candidate names that owner instead of reusing ids that mean nothing
      // (or something unrelated) inside this Video completion.
      let shortBlocks: StudioBlock[];
      if (p.topic.format === "Both") {
        const shared = frozen.intermediate.post!;
        const mapped = shared.shape === 2 && Array.isArray(shared.shortBlocks) && shared.shortBlocks.length > 0;
        shortBlocks = mapped ? structuredClone(shared.shortBlocks) : [{ kind: "plain", text: shared.short }];
      } else shortBlocks = shortCopy;
      if (board.scenes.map(s => s.line).join(" ") !== short) invalid("storyboard-ending");
      // decodeNarrationBoard has already enforced the five-element tuple.
      candidate = { ...metadata, shape: 2, output: "Video", citations, storyboard: board as PreviewBoard, short, shortBlocks,
        shortCitationOwner: p.topic.format === "Both" ? "Post" : "Video", sceneCitations };
    }
    return { state: "done", evidence: { assertions, citations }, candidate };
  } catch (error) {
    if (error instanceof InvalidWriting) return blocked(error.reason, citations);
    throw error;
  }
}
function hasTools(value: Record<string, unknown>): boolean {
  return ["toolCalls", "tool_calls", "function_call", "tools"].some(key => Object.hasOwn(value, key) &&
    (!Array.isArray(value[key]) || (value[key] as unknown[]).length > 0));
}

/** Configured Nax-AI adapter. No fallback, agent loop, tool registry or SDK retries. */
export function createStudioCompletion(ai: Pick<AiService, "options" | "loadSdk" | "scheduleDeadline">): StudioCompletion {
  return async request => {
    const failure = () => new Error("Studio completion unavailable");
    const pair = ai.options().pairs[0];
    if (!pair || pair.provider !== request.provider || pair.modelId !== request.modelId) throw failure();
    let expired = false;
    let cancel: (() => void) | undefined;
    const deadline = new Promise<never>((_, reject) => {
      cancel = ai.scheduleDeadline(30_000, () => { expired = true; reject(failure()); });
    });
    const check = () => { if (expired) throw failure(); };
    const run = async () => {
      const sdk = await ai.loadSdk(); check();
      const providers = await sdk.piProviders([pair.provider]); check();
      const client = await createAiClient(sdk, providers, pair.provider); check();
      const model = await client.model(pair.provider, pair.modelId); check();
      const result = await client.complete(model, { messages: [{ role: "user", content: request.prompt }] });
      check();
      // Return only the text and refusal indicators, not thinking or diagnostics.
      return { text: result.text, stopReason: result.stopReason, ...(result.toolCalls?.length ? { toolCalls: result.toolCalls } : {}) };
    };
    try { return await Promise.race([run(), deadline]); }
    catch { throw failure(); }
    finally { cancel?.(); }
  };
}
