import type {
  NarrationBeat,
  NarrationState,
  NarrationTake,
  NarrationTarget,
  NarrationView,
  NarrationVoice,
  QueueTake,
  SelectTake,
  TakeClaim,
} from "@veyra/contracts";
import type { NarrationConflict } from "./topic-store";

/** The five beats of a saved storyboard, in scene order. */
export const NARRATION_BEATS = ["Hook", "Setup", "Change", "Result", "Takeaway"] as const;

/** The voice presets the narration worker supports. */
export const NARRATION_VOICES = ["River", "Cedar", "A3", "C3", "D", "Puck", "Heart"] as const;

/** The largest seed the 32-bit generator accepts. */
export const MAX_NARRATION_SEED = 2147483647;

/** How long one running audition's lease stays live without renewal. */
export const NARRATION_LEASE_MS = 20 * 60_000;

/** Whether one beat name is one of the five a saved storyboard can speak. */
export function isNarrationBeat(value: unknown): value is NarrationBeat {
  return typeof value === "string" && (NARRATION_BEATS as readonly string[]).includes(value);
}

export function isNarrationTarget(value: unknown): value is NarrationTarget {
  return value === "Continuous" || isNarrationBeat(value);
}

export function isNarrationSpeed(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 75 && value <= 125;
}

function speedFields(speed?: number) {
  return speed === undefined || speed === 100 ? {} : { speed };
}

/** Whether one voice name is one of the presets the worker supports. */
export function isNarrationVoice(value: unknown): value is NarrationVoice {
  return typeof value === "string" && (NARRATION_VOICES as readonly string[]).includes(value);
}

/** Whether one seed is a whole number from 0 through 2147483647. */
export function isNarrationSeed(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_NARRATION_SEED
  );
}

/**
 * Whether a take's beat, voice and seed are values the storage representation
 * holds. The wire rejects anything else before a store sees it; checking here
 * too keeps both stores from ever admitting what the columns refuse.
 */
export function storableNarrationTake(input: {
  beat: unknown;
  speed?: unknown;
  voice: unknown;
  seed: unknown;
}): boolean {
  return (
    isNarrationTarget(input.beat) && isNarrationVoice(input.voice) && isNarrationSeed(input.seed) &&
    (input.speed === undefined || isNarrationSpeed(input.speed))
  );
}

/** The versioned storyboard prefix every saved board document carries. */
export const STORYBOARD_PREFIX = "VeyraStoryboard/1\n";

/** The document limit, counted in code points, before and after encoding. */
export const STORYBOARD_MAX_CODE_POINTS = 4000;

const STORYBOARD_STYLES = ["Color", "Simple", "Documentary"] as const;
const STORYBOARD_KEYS = ["style", "scenes"] as const;
const SCENE_KEYS = ["seconds", "line", "caption", "note"] as const;
const MIN_SCENE_SECONDS = 1;
const MAX_SCENE_SECONDS = 90;

/** One scene of a saved board, exactly as the web decoder reads it. */
export interface NarrationScene {
  seconds: number;
  line: string;
  caption: string;
  note: string;
}

/** One saved board document, exactly as the web decoder reads it. */
export interface NarrationBoard {
  style: (typeof STORYBOARD_STYLES)[number];
  scenes: NarrationScene[];
}

/** A new Video revision only inherits choices that still speak its exact saved lines. */
export function inheritedChoices(
  revisionId: string,
  lines: NarrationLines | null,
  choices: readonly StoredNarrationSelection[],
  takes: readonly Pick<StoredNarrationTake, "id" | "beat" | "line" | "state">[],
): StoredNarrationSelection[] {
  if (!lines) return [];
  return choices.filter((choice) => takes.some((take) =>
    take.id === choice.takeId && take.state === "ready" &&
    take.beat === choice.beat && take.line === lines[choice.beat],
  )).map((choice) => ({ ...choice, revisionId }));
}

/** The stored lifecycle states; `interrupted` is a read projection. */
export type StoredNarrationState = "queued" | "running" | "ready" | "failed";

/** One stored take as both stores hold it; the recording never leaves storage. */
export interface StoredNarrationTake {
  id: string;
  topicId: string;
  revisionId: string;
  beat: NarrationTarget;
  speed?: number;
  line: string;
  voice: NarrationVoice;
  seed: number;
  state: StoredNarrationState;
  /** The private lease of the running attempt; null unless running. */
  lease: string | null;
  /** When the running attempt's lease stops being live; null unless running. */
  leaseExpiresAt: Date | null;
  /** When the take was admitted; views order by this and then by id. */
  queuedAt: Date;
}

/** One stored choice: a revision's selected take for one beat. */
export interface StoredNarrationSelection {
  topicId: string;
  revisionId: string;
  beat: NarrationBeat;
  takeId: string;
}

/** The five saved spoken lines of one board, keyed by beat. */
export type NarrationLines = Record<NarrationBeat, string>;

/**
 * Everything one narration operation reads of the owned Video revision. It is
 * gathered before any check, so the ownership, saved format, head and saved
 * lines of one operation always describe one state of the topic.
 */
export interface NarrationScope {
  /** The stored topic and owned Video revision ids, canonical as persisted. */
  topicId: string;
  revisionId: string;
  /** The topic's current Video head, or null when it has none. */
  headRevisionId: string | null;
  /** The saved line of each beat, or null when the board does not decode. */
  lines: NarrationLines | null;
}

/**
 * The saved board's beat lines, or null when the document is not a board. The
 * API never trusts browser text: this is its own copy of the web decoder's
 * rules, applied to the stored revision text.
 */
export function narrationLinesFrom(text: string): NarrationLines | null {
  const board = decodeNarrationBoard(text);
  if (board === null) return null;
  return Object.fromEntries(
    NARRATION_BEATS.map((beat, index) => [beat, board.scenes[index].line]),
  ) as NarrationLines;
}

/**
 * Decodes one stored board document against the same rules as the studio's
 * decoder: the exact version prefix, the 4000 code point limit before and
 * after canonical serialization, the exact style and scene keys, the three
 * styles, exactly five scenes with whole seconds from 1 to 90, a non-blank
 * line and caption, a string note and no NUL or unpaired surrogate anywhere.
 * Anything else stays literal text, so a legacy or damaged revision has no
 * spoken lines at all.
 */
export function decodeNarrationBoard(text: string): NarrationBoard | null {
  if (!text.startsWith(STORYBOARD_PREFIX)) return null;
  if (Array.from(text).length > STORYBOARD_MAX_CODE_POINTS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(STORYBOARD_PREFIX.length));
  } catch {
    return null;
  }
  const board = readBoard(parsed);
  if (board === null) return null;
  // The stored document must also fit the limit in its canonical form, so no
  // padded or differently escaped copy of a valid board slips past the limit.
  if (Array.from(serializeBoard(board)).length > STORYBOARD_MAX_CODE_POINTS) return null;
  return board;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every expected key is an own property and nothing else is present. */
function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return (
    keys.length === expected.length &&
    expected.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

/** Strings keep their whitespace; only NUL and unpaired surrogates are banned. */
function wellFormed(value: string): boolean {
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

function isSupportedText(value: string): boolean {
  return !value.includes("\0") && wellFormed(value);
}

/** One beat's duration: whole seconds from 1 through 90. */
function validSeconds(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_SCENE_SECONDS &&
    value <= MAX_SCENE_SECONDS
  );
}

function validText(value: unknown, allowBlank: boolean): value is string {
  if (typeof value !== "string") return false;
  if (!isSupportedText(value)) return false;
  return allowBlank || value.trim().length > 0;
}

function readScene(value: unknown): NarrationScene | null {
  if (!isRecord(value) || !hasExactKeys(value, SCENE_KEYS)) return null;
  const { seconds, line, caption, note } = value;
  if (!validSeconds(seconds)) return null;
  if (!validText(line, false) || !validText(caption, false) || !validText(note, true)) return null;
  return { seconds, line, caption, note };
}

function readBoard(value: unknown): NarrationBoard | null {
  if (!isRecord(value) || !hasExactKeys(value, STORYBOARD_KEYS)) return null;
  const { style, scenes } = value;
  if (
    typeof style !== "string" ||
    !(STORYBOARD_STYLES as readonly string[]).includes(style)
  ) {
    return null;
  }
  if (!Array.isArray(scenes) || scenes.length !== NARRATION_BEATS.length) return null;
  const read: NarrationScene[] = [];
  for (const scene of scenes) {
    const parsed = readScene(scene);
    if (parsed === null) return null;
    read.push(parsed);
  }
  return { style: style as NarrationBoard["style"], scenes: read };
}

/** Writes only the specified keys in the example's order as compact JSON. */
function serializeBoard(board: NarrationBoard): string {
  const payload = {
    style: board.style,
    scenes: board.scenes.map((scene) => ({
      seconds: scene.seconds,
      line: scene.line,
      caption: scene.caption,
      note: scene.note,
    })),
  };
  return `${STORYBOARD_PREFIX}${JSON.stringify(payload)}`;
}

/** Canonical ids compare like PostgreSQL compares UUIDs: case-insensitively. */
function sameId(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/**
 * Whether one take belongs in the view of one revision: the revision's own
 * takes of every state, plus ready takes of the same topic with the same beat
 * and the identical saved line. Nothing else is shown, so a changed beat never
 * offers the words a previous board recorded.
 */
export function takeVisibleIn(scope: NarrationScope, take: StoredNarrationTake): boolean {
  if (!sameId(take.topicId, scope.topicId)) return false;
  if (sameId(take.revisionId, scope.revisionId)) return true;
  if (scope.lines === null) return false;
  if (take.state !== "ready") return false;
  return take.line === spokenText(scope.lines, take.beat);
}

function spokenText(lines: NarrationLines, target: NarrationTarget): string {
  return target === "Continuous"
    ? NARRATION_BEATS.map((beat) => lines[beat]).join(" ")
    : lines[target];
}

/** One stored take as the public shape: the lease never leaves storage. */
export function projectNarrationTake(take: StoredNarrationTake, now: Date): NarrationTake {
  return {
    id: take.id,
    revisionId: take.revisionId,
    beat: take.beat,
    voice: take.voice,
    seed: take.seed,
    ...speedFields(take.speed),
    state: projectedState(take, now),
  };
}

/** Whether one stored take is eligible for a claim: only untouched queued work. */
export function claimableNarrationTake(take: StoredNarrationTake): boolean {
  return take.state === "queued";
}

/**
 * Whether a running attempt's lease has stopped being live at `now`. The
 * deadline is reached, not passed: `now >= claim time + 20 minutes`. A running
 * row without a recorded deadline holds no live lease either.
 */
export function narrationLeaseExpired(leaseExpiresAt: Date | null, now: Date): boolean {
  return leaseExpiresAt === null || now.getTime() >= leaseExpiresAt.getTime();
}

/**
 * One stored take as the exact version 1 claim a worker receives. The frozen
 * line, voice and seed travel with the lease, so an edit after admission never
 * reaches a running attempt.
 */
export function projectTakeClaim(take: StoredNarrationTake, lease: string): TakeClaim {
  return {
    version: 1,
    id: take.id,
    lease,
    line: take.line,
    voice: take.voice,
    seed: take.seed,
    ...speedFields(take.speed),
  };
}

/** The transition one finish persists, or the conflict that stops it. */
export type NarrationFinishPlan =
  | NarrationConflict
  | { readonly state: "failed" }
  | { readonly state: "ready"; readonly audio: Buffer<ArrayBuffer> };

/**
 * Plans one finish against the stored take the caller locked. Only a running
 * attempt under this exact live lease may finish, and only once: a queued,
 * ready or failed take, a lease of another attempt and a lease whose deadline
 * has been reached all conflict. A null recording is the failure report; a
 * recording is stored with the take, so a failed attempt never carries bytes.
 */
export function planNarrationFinish(
  take: StoredNarrationTake,
  lease: string,
  audio: Buffer<ArrayBuffer> | null,
  now: Date,
): NarrationFinishPlan {
  if (take.state !== "running") return { conflict: true };
  if (take.lease === null || take.lease.toLowerCase() !== lease.toLowerCase()) {
    return { conflict: true };
  }
  if (narrationLeaseExpired(take.leaseExpiresAt, now)) return { conflict: true };
  return audio === null ? { state: "failed" } : { state: "ready", audio };
}

/**
 * The public state of one stored take at `now`. A running attempt whose lease
 * deadline has been reached is shown as interrupted; every other state is
 * reported as stored.
 */
function projectedState(take: StoredNarrationTake, now: Date): NarrationState {
  if (take.state !== "running") return take.state;
  return narrationLeaseExpired(take.leaseExpiresAt, now) ? "interrupted" : "running";
}

/** Everything one view projects from; both stores build the same shape. */
export interface NarrationViewProjection {
  scope: NarrationScope;
  /** Every take the store found for the topic, unfiltered. */
  takes: readonly StoredNarrationTake[];
  /** The revision's stored choices, at most one per beat. */
  selections: readonly StoredNarrationSelection[];
  now: Date;
}

/** The stored choice of one revision and beat, or null when nothing is chosen. */
export function selectedTakeId(
  selections: readonly StoredNarrationSelection[],
  scope: NarrationScope,
  beat: NarrationBeat,
): string | null {
  const chosen = selections.find(
    (row) => row.beat === beat && sameId(row.revisionId, scope.revisionId),
  );
  return chosen === undefined ? null : chosen.takeId;
}

/**
 * Projects one revision's view: the visible takes ordered by queue time then
 * id ascending, and one choice per beat, null where nothing is chosen. Every
 * call returns detached copies of stored state.
 */
export function projectNarrationView(projection: NarrationViewProjection): NarrationView {
  const { scope, now } = projection;
  const takes = projection.takes
    .filter((take) => takeVisibleIn(scope, take))
    .sort(compareQueueOrder)
    .map((take) => projectNarrationTake(take, now));
  const selected = Object.fromEntries(
    NARRATION_BEATS.map((beat) => [beat, selectedTakeId(projection.selections, scope, beat)]),
  ) as Record<NarrationBeat, string | null>;
  return { takes, selected };
}

/** Views order by queue time first, then by id ascending. */
function compareQueueOrder(left: StoredNarrationTake, right: StoredNarrationTake): number {
  const byTime = left.queuedAt.getTime() - right.queuedAt.getTime();
  if (byTime !== 0) return byTime;
  const leftId = left.id.toLowerCase();
  const rightId = right.id.toLowerCase();
  if (leftId < rightId) return -1;
  return leftId > rightId ? 1 : 0;
}

/** The queued input one accepted request would persist, frozen. */
export interface NarrationTakeInput {
  beat: NarrationTarget;
  speed?: number;
  line: string;
  voice: NarrationVoice;
  seed: number;
}

/** The outcome of checking one queue request against the revision it names. */
export type NarrationQueuePlan =
  | { readonly outcome: "conflict" }
  | { readonly outcome: "queue"; readonly input: NarrationTakeInput };

/**
 * Plans one queue request. Only the current head of a decodable saved board
 * may queue, and only for the exact saved line of the requested beat: a
 * superseded revision, a legacy or damaged board and a line that differs by
 * even one whitespace character all conflict, before any duplicate is looked
 * up.
 */
export function planNarrationQueue(scope: NarrationScope, request: QueueTake): NarrationQueuePlan {
  if (scope.headRevisionId === null || !sameId(scope.headRevisionId, scope.revisionId)) {
    return { outcome: "conflict" };
  }
  if (scope.lines === null) return { outcome: "conflict" };
  // Only a request the storage representation can hold is admitted: the wire
  // rejects the rest before it reaches a store.
  if (!storableNarrationTake(request)) return { outcome: "conflict" };
  const line = spokenText(scope.lines, request.beat);
  if (typeof line !== "string" || line !== request.line) return { outcome: "conflict" };
  return {
    outcome: "queue",
    input: { beat: request.beat, line, voice: request.voice, seed: request.seed, ...speedFields(request.speed) },
  };
}

/**
 * Whether a stored take is the identical request already admitted: the same
 * topic and revision, and the same frozen beat, line, voice and seed. A repeat
 * of the identical request is answered with the current view; anything else
 * under the same take id is a different request and conflicts.
 */
export function sameNarrationRequest(
  take: StoredNarrationTake,
  scope: NarrationScope,
  input: NarrationTakeInput,
): boolean {
  return (
    sameId(take.topicId, scope.topicId) &&
    sameId(take.revisionId, scope.revisionId) &&
    take.beat === input.beat &&
    take.line === input.line &&
    take.voice === input.voice &&
    (take.speed ?? 100) === (input.speed ?? 100) &&
    take.seed === input.seed
  );
}

/** Everything one selection is checked against. */
export interface NarrationSelectionState {
  scope: NarrationScope;
  /** Every take the store found for the topic, unfiltered. */
  takes: readonly StoredNarrationTake[];
  /** The revision's stored choice for the requested beat, or null for none. */
  current: string | null;
}

/** The outcome of checking one selection request. */
export type NarrationSelectPlan =
  | { readonly outcome: "missing" }
  | { readonly outcome: "conflict" }
  | { readonly outcome: "unchanged"; readonly takeId: string }
  | { readonly outcome: "select"; readonly takeId: string };

/**
 * Plans one selection, in the documented order: the head of the saved board,
 * then a candidate visible in this revision's view for this beat and already
 * ready, then the expected choice. A candidate that is absent, foreign, of
 * another beat or of a line this revision no longer holds is missing; a
 * visible candidate that has not finished is a conflict; a different expected
 * choice is a conflict as well. Choosing the take that is already chosen with
 * the matching expected choice succeeds unchanged.
 */
export function planNarrationSelection(
  state: NarrationSelectionState,
  request: SelectTake,
): NarrationSelectPlan {
  const { scope, current } = state;
  if (scope.headRevisionId === null || !sameId(scope.headRevisionId, scope.revisionId)) {
    return { outcome: "conflict" };
  }
  if (scope.lines === null) return { outcome: "conflict" };
  const candidate = state.takes.find((take) => sameId(take.id, request.takeId));
  if (candidate === undefined) return { outcome: "missing" };
  if (candidate.beat !== request.beat) return { outcome: "missing" };
  if (!takeVisibleIn(scope, candidate)) return { outcome: "missing" };
  if (candidate.state !== "ready") return { outcome: "conflict" };
  if (!expectedChoice(current, request.expected)) return { outcome: "conflict" };
  if (current !== null && sameId(current, candidate.id)) {
    return { outcome: "unchanged", takeId: candidate.id };
  }
  return { outcome: "select", takeId: candidate.id };
}

/** Whether the expected choice is the choice currently stored for the beat. */
function expectedChoice(current: string | null, expected: string | null): boolean {
  if (current === null) return expected === null;
  return expected !== null && sameId(current, expected);
}
