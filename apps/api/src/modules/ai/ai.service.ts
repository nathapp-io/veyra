import { BadRequestException, Injectable } from "@nestjs/common";
import type {
  AiDraftPost,
  AiDraftPostInput,
  AiOptions,
  AiPair,
  AiSuggestionInput,
  AiSuggestions,
  AiTestInput,
  AiTestResult,
} from "@veyra/contracts";
import { createAiClient } from "./ai-gateway";
import { parseSuggestions } from "./suggestions";

export const PROMPT = "Reply with OK" as const;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const PROBE_DEADLINE_MS = 15000;
const SUGGESTION_DEADLINE_MS = 30000;
const WRITING_DEADLINE_MS = 30000;
const DRAFT_MAX_POINTS = 4000;

type NaxAiModule = typeof import("@nathapp/nax-ai");
type DeadlineScheduler = (milliseconds: number, onDeadline: () => void) => () => void;

/** Fixed public failure for every admitted-probe failure; carries no details. */
export class AiTestFailedError extends Error {
  constructor() {
    super("Connection test failed");
    this.name = "AiTestFailedError";
  }
}

export class AiSuggestionFailedError extends Error {
  constructor() {
    super("Suggestions unavailable");
    this.name = "AiSuggestionFailedError";
  }
}

/** Fixed public failure for every admitted writing failure; carries no details. */
export class AiDraftPostFailedError extends Error {
  constructor() {
    super("Writing unavailable");
    this.name = "AiDraftPostFailedError";
  }
}

@Injectable()
export class AiService {
  private readonly configuredPairs: AiPair[];

  /**
   * Replaceable lazy SDK boundary. The package is imported only when a probe
   * runs, so the API starts without model credentials or client construction.
   */
  loadSdk: () => Promise<NaxAiModule> = () => import("@nathapp/nax-ai");

  /** Replaceable parser boundary so endpoint tests can observe exact input. */
  parseSuggestion = parseSuggestions;

  /** Replaceable timer boundary so tests can drive request deadlines. */
  scheduleDeadline: DeadlineScheduler = (milliseconds, onDeadline) => {
    const timer = setTimeout(onDeadline, milliseconds);
    return () => clearTimeout(timer);
  };

  constructor() {
    this.configuredPairs = parsePairs(process.env.VEYRA_AI_PAIRS);
  }

  options(): AiOptions {
    return { pairs: this.configuredPairs.map(({ provider, modelId }) => ({ provider, modelId })), prompt: PROMPT };
  }

  async suggest(input: AiSuggestionInput): Promise<AiSuggestions> {
    let expired = false;
    let cancelDeadline: (() => void) | undefined;
    const deadline = new Promise<"expired">((resolve) => {
      cancelDeadline = this.scheduleDeadline(SUGGESTION_DEADLINE_MS, () => {
        expired = true;
        resolve("expired");
      });
    });
    try {
      const outcome = await Promise.race([this.requestSuggestions(input, () => expired), deadline]);
      if (outcome === "expired" || outcome === null) throw new AiSuggestionFailedError();
      return outcome;
    } catch (error) {
      if (error instanceof AiSuggestionFailedError) throw error;
      throw new AiSuggestionFailedError();
    } finally {
      cancelDeadline?.();
    }
  }

  private async requestSuggestions(
    input: AiSuggestionInput,
    expired: () => boolean,
  ): Promise<AiSuggestions | null> {
    try {
      const sdk = await this.loadSdk();
      if (expired()) return null;
      const providers = await sdk.piProviders([input.provider]);
      if (expired()) return null;
      const client = await createAiClient(sdk, providers, input.provider);
      if (expired()) return null;
      const model = await client.model(input.provider, input.modelId);
      if (expired()) return null;
      const result = await client.complete(model, { messages: [{ role: "user", content: input.prompt }] });
      if (expired() || result.stopReason !== "stop") return null;
      return this.parseSuggestion(input.kind, result.text);
    } catch {
      return null;
    }
  }

  /**
   * One bounded suggested-post generation. Every setup stage runs inside the
   * deadline, and no stage advances after expiry. Any failure maps to the
   * fixed public error so prompts, completions and SDK diagnostics stay out of
   * responses and logs.
   */
  async draftPost(input: AiDraftPostInput): Promise<AiDraftPost> {
    let expired = false;
    let cancelDeadline: (() => void) | undefined;
    const deadline = new Promise<"expired">((resolve) => {
      cancelDeadline = this.scheduleDeadline(WRITING_DEADLINE_MS, () => {
        expired = true;
        resolve("expired");
      });
    });
    try {
      const outcome = await Promise.race([this.requestDraftPost(input, () => expired), deadline]);
      if (outcome === "expired" || outcome === null) throw new AiDraftPostFailedError();
      return outcome;
    } catch (error) {
      if (error instanceof AiDraftPostFailedError) throw error;
      throw new AiDraftPostFailedError();
    } finally {
      cancelDeadline?.();
    }
  }

  private async requestDraftPost(
    input: AiDraftPostInput,
    expired: () => boolean,
  ): Promise<AiDraftPost | null> {
    try {
      const sdk = await this.loadSdk();
      if (expired()) return null;
      const providers = await sdk.piProviders([input.provider]);
      if (expired()) return null;
      const client = await createAiClient(sdk, providers, input.provider);
      if (expired()) return null;
      const model = await client.model(input.provider, input.modelId);
      if (expired()) return null;
      const result = await client.complete(model, {
        messages: [{ role: "user", content: input.prompt }],
      });
      if (expired() || result.stopReason !== "stop") return null;
      const text = usableDraftText(result.text);
      return text === null ? null : { text };
    } catch {
      return null;
    }
  }

  async test(input: AiTestInput): Promise<AiTestResult> {
    const permitted = this.options().pairs.some(
      (pair) => pair.provider === input.provider && pair.modelId === input.modelId,
    );
    if (!permitted) throw new BadRequestException();

    let expired = false;
    let cancelDeadline: (() => void) | undefined;
    const deadline = new Promise<"expired">((resolve) => {
      cancelDeadline = this.scheduleDeadline(PROBE_DEADLINE_MS, () => {
        expired = true;
        resolve("expired");
      });
    });

    let outcome: "connected" | "failed" | "expired";
    try {
      outcome = await Promise.race([this.probe(input, () => expired), deadline]);
    } catch {
      throw new AiTestFailedError();
    } finally {
      cancelDeadline?.();
    }
    if (outcome !== "connected") throw new AiTestFailedError();
    return { connected: true };
  }

  private async probe(
    input: AiTestInput,
    expired: () => boolean,
  ): Promise<"connected" | "failed"> {
    try {
      const sdk = await this.loadSdk();
      if (expired()) return "failed";
      const providers = await sdk.piProviders([input.provider]);
      if (expired()) return "failed";
      const client = await createAiClient(sdk, providers, input.provider);
      if (expired()) return "failed";
      const model = await client.model(input.provider, input.modelId);
      if (expired()) return "failed";
      const result = await client.complete(model, {
        messages: [{ role: "user", content: PROMPT }],
      });
      const matched = result.stopReason === "stop" && typeof result.text === "string" &&
        result.text.trim() === "OK";
      return matched ? "connected" : "failed";
    } catch {
      return "failed";
    }
  }
}

/**
 * Raw completion text: 1-4000 Unicode code points including padding, no NUL
 * and no lone surrogate, nonblank after trimming. The trimmed text is returned.
 */
function usableDraftText(value: unknown): string | null {
  if (typeof value !== "string" || value.includes("\0") || !isWellFormedUnicode(value)) {
    return null;
  }
  const points = Array.from(value).length;
  if (points < 1 || points > DRAFT_MAX_POINTS || value.trim().length === 0) return null;
  return value.trim();
}

function isWellFormedUnicode(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function parsePairs(raw: string | undefined): AiPair[] {
  if (raw === undefined) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(validPair)) return [];
  const seen = new Set<string>();
  const unique: AiPair[] = [];
  for (const candidate of parsed) {
    const pair = candidate as AiPair;
    // JSON encoding preserves tuple boundaries and avoids delimiter collisions.
    const identity = JSON.stringify([pair.provider, pair.modelId]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    unique.push({ provider: pair.provider, modelId: pair.modelId });
  }
  return unique;
}

function validPair(value: unknown): value is AiPair {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes("provider") || !keys.includes("modelId")) return false;
  const pair = value as Record<string, unknown>;
  return validIdentifier(pair.provider) && validIdentifier(pair.modelId);
}

function validIdentifier(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = IDENTIFIER.exec(value);
  // JavaScript's `$` may match before a final line terminator; comparing the
  // matched text to the complete input enforces the required full-string rule.
  return match?.[0] === value;
}
