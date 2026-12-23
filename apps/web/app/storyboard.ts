import type { Style } from "@veyra/contracts";

export const STORYBOARD_PREFIX = "VeyraStoryboard/1\n";
export const STORYBOARD_MAX_CODE_POINTS = 4000;
export const STORYBOARD_STYLES = ["Color", "Simple", "Documentary"] as const;
export const STORYBOARD_SCENE_NAMES = [
  "Hook",
  "Setup",
  "Change",
  "Result",
  "Takeaway",
] as const;

export type StoryboardScene = {
  seconds: number;
  line: string;
  caption: string;
  note: string;
};

export type Storyboard = {
  style: Style;
  scenes: StoryboardScene[];
};

export type StoryboardEncodeResult =
  | { ok: true; text: string }
  | { ok: false; reason: "invalid" | "too-long" };

export type StoryboardDecodeResult =
  | { kind: "storyboard"; storyboard: Storyboard }
  | { kind: "text"; text: string };

const STORYBOARD_KEYS = ["style", "scenes"] as const;
const SCENE_KEYS = ["seconds", "line", "caption", "note"] as const;
const EXAMPLE_SECONDS = [4, 6, 6, 7, 7] as const;
const STYLE_SET: ReadonlySet<string> = new Set<string>(STORYBOARD_STYLES);
const MIN_SECONDS = 1;
const MAX_SECONDS = 90;

/** A new draft keeps the example timing with every text field empty. */
export function newStoryboard(style: Style = "Color"): Storyboard {
  return {
    style,
    scenes: EXAMPLE_SECONDS.map((seconds) => ({
      seconds,
      line: "",
      caption: "",
      note: "",
    })),
  };
}

/**
 * Encode a validated storyboard as the versioned document. Input is checked
 * before serialization so NUL and lone surrogates never reach JSON.stringify,
 * and the finished document including prefix and escapes must fit the limit.
 */
export function encodeStoryboard(value: unknown): StoryboardEncodeResult {
  const storyboard = readStoryboard(value);
  if (storyboard === null) return { ok: false, reason: "invalid" };
  const text = serializeStoryboard(storyboard);
  if (Array.from(text).length > STORYBOARD_MAX_CODE_POINTS) {
    return { ok: false, reason: "too-long" };
  }
  return { ok: true, text };
}

/**
 * Decode a marked storyboard revision. Anything without the exact version
 * prefix, outside the document limit, malformed or failing validation stays
 * literal text for the caller to show unchanged.
 */
export function decodeStoryboard(text: string): StoryboardDecodeResult {
  if (!text.startsWith(STORYBOARD_PREFIX)) return { kind: "text", text };
  if (Array.from(text).length > STORYBOARD_MAX_CODE_POINTS) {
    return { kind: "text", text };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(STORYBOARD_PREFIX.length));
  } catch {
    return { kind: "text", text };
  }
  const storyboard = readStoryboard(parsed);
  if (storyboard === null) return { kind: "text", text };
  if (
    Array.from(serializeStoryboard(storyboard)).length >
    STORYBOARD_MAX_CODE_POINTS
  ) {
    return { kind: "text", text };
  }
  return { kind: "storyboard", storyboard };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every expected key is an own property and nothing else is present. */
function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return (
    keys.length === expected.length &&
    expected.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function isStoryboardStyle(value: unknown): value is Style {
  return typeof value === "string" && STYLE_SET.has(value);
}

function isWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** Strings keep their whitespace; only NUL and unpaired surrogates are banned. */
function validStoryboardText(
  value: unknown,
  allowBlank: boolean,
): value is string {
  if (typeof value !== "string") return false;
  if (value.includes("\0") || !isWellFormedUnicode(value)) return false;
  return allowBlank || value.trim().length > 0;
}

function readScene(value: unknown): StoryboardScene | null {
  if (!isRecord(value) || !hasExactKeys(value, SCENE_KEYS)) return null;
  const { seconds, line, caption, note } = value;
  if (
    typeof seconds !== "number" ||
    !Number.isInteger(seconds) ||
    seconds < MIN_SECONDS ||
    seconds > MAX_SECONDS
  ) {
    return null;
  }
  if (
    !validStoryboardText(line, false) ||
    !validStoryboardText(caption, false) ||
    !validStoryboardText(note, true)
  ) {
    return null;
  }
  return { seconds, line, caption, note };
}

function readStoryboard(value: unknown): Storyboard | null {
  if (!isRecord(value) || !hasExactKeys(value, STORYBOARD_KEYS)) return null;
  const { style, scenes } = value;
  if (!isStoryboardStyle(style)) return null;
  if (!Array.isArray(scenes) || scenes.length !== STORYBOARD_SCENE_NAMES.length) {
    return null;
  }
  const readScenes: StoryboardScene[] = [];
  for (const scene of scenes) {
    const read = readScene(scene);
    if (read === null) return null;
    readScenes.push(read);
  }
  return { style, scenes: readScenes };
}

/** Write only the specified keys, in the example's order, as compact JSON. */
function serializeStoryboard(storyboard: Storyboard): string {
  const payload = {
    style: storyboard.style,
    scenes: storyboard.scenes.map((scene) => ({
      seconds: scene.seconds,
      line: scene.line,
      caption: scene.caption,
      note: scene.note,
    })),
  };
  return `${STORYBOARD_PREFIX}${JSON.stringify(payload)}`;
}
