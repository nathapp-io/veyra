import type { AiSuggestionInput, AiSuggestions } from "@veyra/contracts";

const MAX_LENGTH: Record<AiSuggestionInput["kind"], number> = {
  topic: 160,
  source: 1000,
  claim: 1000,
};

/** Parse a complete model completion, accepting only an entirely valid list. */
export function parseSuggestions(
  kind: AiSuggestionInput["kind"],
  text: unknown,
): AiSuggestions | null {
  if (typeof text !== "string") return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }

  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 3) return null;

  const items: string[] = [];
  for (const candidate of parsed) {
    if (typeof candidate !== "string") return null;
    const trimmed = candidate.trim();
    if (
      trimmed.length === 0 ||
      trimmed.includes("\0") ||
      trimmed.includes("\r") ||
      trimmed.includes("\n") ||
      !isWellFormedUnicode(trimmed) ||
      [...trimmed].length > MAX_LENGTH[kind]
    ) {
      return null;
    }
    items.push(trimmed);
  }

  return { items };
}

function isWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}
