import { Injectable } from "@nestjs/common";
import type { AiOptions, AiPair } from "@veyra/contracts";

const PROMPT = "Reply with OK" as const;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

@Injectable()
export class AiService {
  private readonly configuredPairs: AiPair[];

  constructor() {
    this.configuredPairs = parsePairs(process.env.VEYRA_AI_PAIRS);
  }

  options(): AiOptions {
    return { pairs: this.configuredPairs.map(({ provider, modelId }) => ({ provider, modelId })), prompt: PROMPT };
  }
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
