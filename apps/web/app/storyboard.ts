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

export type StoryboardIssueField =
  | "seconds"
  | "line"
  | "caption"
  | "note"
  | "document";

/**
 * One corrective message for an unsaved draft. `scene` is the beat the message
 * blames, or null when the whole document is at fault.
 */
export type StoryboardIssue = {
  scene: number | null;
  field: StoryboardIssueField;
  message: string;
};

export type StoryboardTiming = {
  /** Each beat's start in seconds; null once a preceding beat is invalid. */
  starts: (number | null)[];
  /** The whole runtime, or null while any beat's seconds are invalid. */
  total: number | null;
};

const STORYBOARD_KEYS = ["style", "scenes"] as const;
const SCENE_KEYS = ["seconds", "line", "caption", "note"] as const;
const EXAMPLE_SECONDS = [4, 6, 6, 7, 7] as const;
const STYLE_SET: ReadonlySet<string> = new Set<string>(STORYBOARD_STYLES);
const MIN_SECONDS = 1;
const MAX_SECONDS = 90;
/** The Takeaway line closes the video, so its text is the spoken ending. */
const SPOKEN_ENDING_INDEX = STORYBOARD_SCENE_NAMES.length - 1;
const OVERSIZE_MESSAGE =
  "The storyboard is over the 4,000-character limit. Shorten a line, caption or note.";
const UNSERIALIZABLE_MESSAGE =
  "The storyboard could not be encoded. Check every beat.";

/** A beat's name for messages and headings, with a fallback beyond the five. */
export function storyboardSceneName(index: number): string {
  return STORYBOARD_SCENE_NAMES[index] ?? `Scene ${index + 1}`;
}

/** Strings keep their whitespace; only NUL and unpaired surrogates are banned. */
function isSupportedText(value: string): boolean {
  return !value.includes("\0") && isWellFormedUnicode(value);
}

/** One beat's editable duration, in whole seconds from 1 through 90. */
export function validSceneSeconds(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_SECONDS &&
    value <= MAX_SECONDS
  );
}

/**
 * Where each beat starts, derived from the preceding durations, and the total
 * runtime. An invalid duration leaves that beat's own start standing because
 * only preceding beats matter, and suppresses every later start and the total.
 */
export function storyboardTiming(storyboard: Storyboard): StoryboardTiming {
  const starts: (number | null)[] = [];
  let elapsed = 0;
  let counting = true;
  for (const scene of storyboard.scenes) {
    if (!counting) {
      starts.push(null);
      continue;
    }
    starts.push(elapsed);
    if (!validSceneSeconds(scene.seconds)) {
      counting = false;
      continue;
    }
    elapsed += scene.seconds;
  }
  return { starts, total: counting ? elapsed : null };
}

/**
 * What the creator still has to fix before this draft could be saved. Every
 * beat is checked for its duration, its spoken line and its caption, NUL and
 * unpaired surrogates are refused exactly as serialization refuses them, and
 * the finished document must fit the encoded limit. Messages name the beat
 * they blame so the creator can find it.
 */
export function storyboardIssues(storyboard: Storyboard): StoryboardIssue[] {
  const issues: StoryboardIssue[] = [];
  storyboard.scenes.forEach((scene, index) => {
    const name = storyboardSceneName(index);
    if (!validSceneSeconds(scene.seconds)) {
      issues.push({
        scene: index,
        field: "seconds",
        message: `${name}: enter whole seconds from 1 to 90.`,
      });
    }
    if (!isSupportedText(scene.line)) {
      issues.push({
        scene: index,
        field: "line",
        message: `${name}: remove unsupported characters from the spoken line.`,
      });
    } else if (scene.line.trim().length === 0) {
      issues.push({
        scene: index,
        field: "line",
        message:
          index === SPOKEN_ENDING_INDEX
            ? `${name}: add the spoken ending.`
            : `${name}: add the spoken line.`,
      });
    }
    if (!isSupportedText(scene.caption)) {
      issues.push({
        scene: index,
        field: "caption",
        message: `${name}: remove unsupported characters from the caption.`,
      });
    } else if (scene.caption.trim().length === 0) {
      issues.push({
        scene: index,
        field: "caption",
        message: `${name}: add a caption.`,
      });
    } else if (!captionCues(scene)) {
      issues.push({scene: index, field: "caption",
        message: name + " needs up to 12 timed lines in increasing order within the scene. Start with [0.00] followed by text."});
    }
    if (!isSupportedText(scene.note)) {
      issues.push({
        scene: index,
        field: "note",
        message: `${name}: remove unsupported characters from the delivery note.`,
      });
    }
  });
  if (issues.length > 0) return issues;
  // Every field passed the same checks serialization makes, so only the
  // document limit can still refuse this draft.
  const encoded = encodeStoryboard(storyboard);
  if (!encoded.ok) {
    issues.push({
      scene: null,
      field: "document",
      message:
        encoded.reason === "too-long"
          ? OVERSIZE_MESSAGE
          : UNSERIALIZABLE_MESSAGE,
    });
  }
  return issues;
}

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
  if (!isSupportedText(value)) return false;
  return allowBlank || value.trim().length > 0;
}

function readScene(value: unknown): StoryboardScene | null {
  if (!isRecord(value) || !hasExactKeys(value, SCENE_KEYS)) return null;
  const { seconds, line, caption, note } = value;
  if (!validSceneSeconds(seconds)) return null;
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


/** Timed captions start at zero and use scene-local seconds, rounded to video frames. */
export function captionCues({caption, seconds}: StoryboardScene) {
  if (!caption.startsWith("[0.00]")) return [{start: 0, text: caption}];
  const cues: {start: number; text: string}[] = [];
  for (const line of caption.trim().split(/\r\n?|\n/)) {
    const match = /^\[(\d{1,3})\.(\d{2})\]\s+(.+)$/.exec(line);
    if (!match || !match[3].trim() || cues.length >= 12) return null;
    const ticks = Number(match[1])*100 + Number(match[2]);
    const start = Math.round(ticks*30/100)/30;
    if (start >= seconds || start <= (cues.at(-1)?.start ?? -1)) return null;
    cues.push({start, text: match[3].trim()});
  }
  return cues;
}

export function captionTranscript(scene: StoryboardScene) {
  return captionCues(scene)?.map(cue => cue.text).join(" ") ?? scene.caption;
}
