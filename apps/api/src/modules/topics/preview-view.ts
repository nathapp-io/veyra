import type {
  NarrationBeat,
  PreviewBoard,
  PreviewErrorCode,
  PreviewJob,
  PreviewSelectedTakeIds,
  PreviewSlots,
  PreviewSoundtrack,
  PreviewView,
  PreviewVisualIds,
  PreviewVisualMime,
  PreviewVisualMimes,
  QueuePreview,
  Style,
} from "@veyra/contracts";
import { NARRATION_BEATS, type NarrationBoard } from "./narration-view";
import type { SavedSlots } from "./render-view";
import type { StoredNarrationSelection } from "./narration-view";

/**
 * The renderer version every preview job of this build is frozen for. It is
 * part of a job's identity, so a renderer change never shares a frozen job
 * with an earlier one.
 */
export const PREVIEW_RENDERER_VERSION = 1;

/** The persisted preview lifecycle states; `interrupted` is a read projection. */
export type StoredPreviewState = "queued" | "running" | "ready" | "failed";

/** One stored preview job as both stores hold it; the lease never leaves storage. */
export interface StoredPreviewJob {
  id: string;
  topicId: string;
  revisionId: string;
  /** The renderer version the frozen inputs were admitted for. */
  rendererVersion: number;
  /** The decoded board frozen at admission; later edits never reach it. */
  board: PreviewBoard;
  visuals: PreviewVisualIds;
  soundtrack: PreviewSoundtrack;
  state: StoredPreviewState;
  /** Why a failed job failed; null in every other state. */
  error: PreviewErrorCode | null;
  /** The private lease of the running attempt; null unless running. */
  lease: string | null;
  /** When the running attempt's lease stops being live; null unless running. */
  leaseExpiresAt: Date | null;
  /** How many times a worker has claimed the job. */
  attempts: number;
}

/** The saved narration choice of one beat, as a preview admission reads it. */
export interface PreviewSelection {
  takeId: string;
  /** Whether the chosen take has finished recording. */
  ready: boolean;
}

/** The five beat choices in scene order, null where a beat is unselected. */
export type PreviewSelections = PreviewSlots<PreviewSelection | null>;

/**
 * The canonical effective-inputs key of one preview: topic, revision,
 * renderer version and all five visual slots, then the soundtrack. UUIDs
 * compare case-insensitively, as PostgreSQL does, an empty visual slot is an
 * empty field, and the field order is fixed, so the key order of a submitted
 * body never changes the key.
 */
export function previewKey(
  topicId: string,
  revisionId: string,
  rendererVersion: number,
  visuals: PreviewVisualIds,
  soundtrack: PreviewSoundtrack,
): string {
  return [
    topicId.toLowerCase(),
    revisionId.toLowerCase(),
    `v${rendererVersion}`,
    ...Array.from({ length: NARRATION_BEATS.length }, (_unused, index) => canonical(visuals[index])),
    ...soundtrackParts(soundtrack),
  ].join(":");
}

/** The soundtrack's fields of a key: its kind, then the ids it names. */
function soundtrackParts(soundtrack: PreviewSoundtrack): string[] {
  if (soundtrack.kind === "silent") return ["silent"];
  if (soundtrack.kind === "wav") return ["wav", canonical(soundtrack.assetId)];
  return ["narration", ...soundtrack.takeIds.map((id) => canonical(id))];
}

/** One id as it compares: lowercased, or empty for an absent value. */
function canonical(value: unknown): string {
  return typeof value === "string" ? value.toLowerCase() : "";
}

/** Whether two ids name the same stored row, matching as PostgreSQL does. */
function sameId(left: unknown, right: unknown): boolean {
  return (
    typeof left === "string" &&
    typeof right === "string" &&
    left.toLowerCase() === right.toLowerCase()
  );
}

/** The five saved visual slot values of one revision, in beat order. */
export function savedVisuals(slots: SavedSlots): PreviewVisualIds {
  return [slots.Hook, slots.Setup, slots.Change, slots.Result, slots.Takeaway];
}

/** The MIME type of one saved visual asset, as the three slots may hold. */
export function previewVisualMime(mime: string | null): PreviewVisualMime | null {
  if (mime === null) return null;
  if (mime === "image/png" || mime === "image/jpeg" || mime === "video/mp4") return mime;
  throw new TypeError(`A visual slot cannot hold ${mime}`);
}

/**
 * The MIME type of each saved visual slot, null where the slot is empty. The
 * map keys are the canonical asset ids the slots reference.
 */
export function previewVisualMimes(
  slots: SavedSlots,
  mimes: ReadonlyMap<string, string>,
): PreviewVisualMimes {
  return savedVisuals(slots).map((id) =>
    id === null ? null : previewVisualMime(mimes.get(id.toLowerCase()) ?? null),
  ) as PreviewVisualMimes;
}

/** The five beat choices from stored rows that already know their state. */
export function previewSelectionsFrom(
  choices: readonly { beat: NarrationBeat; takeId: string; ready: boolean }[],
): PreviewSelections {
  return NARRATION_BEATS.map((beat) => {
    const row = choices.find((choice) => choice.beat === beat);
    return row === undefined ? null : { takeId: row.takeId, ready: row.ready };
  }) as PreviewSelections;
}

/** The selected take id of each beat, null where nothing is selected. */
export function previewSelected(
  selections: readonly StoredNarrationSelection[],
): PreviewSelectedTakeIds {
  return NARRATION_BEATS.map((beat) => {
    const row = selections.find((selection) => selection.beat === beat);
    return row === undefined ? null : row.takeId;
  }) as PreviewSelectedTakeIds;
}

/** The decoded board as the exact version 1 contract object a claim carries. */
export function previewBoard(board: NarrationBoard): PreviewBoard {
  return {
    style: board.style,
    scenes: board.scenes.map((scene) => ({
      seconds: scene.seconds,
      line: scene.line,
      caption: scene.caption,
      note: scene.note,
    })) as PreviewSlots<PreviewBoard["scenes"][number]>,
  };
}

/**
 * A stored board as the contract shape: the three styles the decoder accepts,
 * exactly five scenes, and each scene's four fields. A row this store wrote
 * always decodes; anything else is a damaged row, never a board.
 */
export function storedPreviewBoard(value: unknown): PreviewBoard {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Stored preview board must be an object");
  }
  const { style, scenes } = value as { style: unknown; scenes: unknown };
  if (style !== "Color" && style !== "Simple" && style !== "Documentary") {
    throw new TypeError("Stored preview board style is unknown");
  }
  if (!Array.isArray(scenes) || scenes.length !== NARRATION_BEATS.length) {
    throw new TypeError("Stored preview board must carry five scenes");
  }
  const read = scenes.map((scene) => storedPreviewScene(scene));
  return { style: style as Style, scenes: read as PreviewSlots<PreviewBoard["scenes"][number]> };
}

/** One stored scene: whole seconds, and the three frozen text fields. */
function storedPreviewScene(value: unknown): PreviewBoard["scenes"][number] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Stored preview scene must be an object");
  }
  const { seconds, line, caption, note } = value as Record<string, unknown>;
  if (typeof seconds !== "number" || typeof line !== "string") {
    throw new TypeError("Stored preview scene is malformed");
  }
  if (typeof caption !== "string" || typeof note !== "string") {
    throw new TypeError("Stored preview scene is malformed");
  }
  return { seconds, line, caption, note };
}

/** Everything one preview admission reads of the topic and owned revision. */
export interface PreviewAdmission {
  /** The stored topic and owned Video revision ids, canonical as persisted. */
  topicId: string;
  revisionId: string;
  /** The topic's current Video head, or null when it has none. */
  headRevisionId: string | null;
  /** Whether the topic is archived; an archived topic admits nothing. */
  archived: boolean;
  /** The saved board decoded from the revision text, or null when it does not. */
  board: NarrationBoard | null;
  /** The six saved slot values of the owned Video revision. */
  savedSlots: SavedSlots;
  /** The MIME type of each saved visual slot, null where the slot is empty. */
  visualMimes: PreviewVisualMimes;
  /** The revision's saved narration choice of each beat. */
  selections: PreviewSelections;
}

/** The inputs one admission freezes into its job. */
export interface FrozenPreview {
  board: PreviewBoard;
  visuals: PreviewVisualIds;
  soundtrack: PreviewSoundtrack;
  rendererVersion: number;
  /** The canonical effective-inputs key every dedupe and request mapping uses. */
  key: string;
}

/** The outcome of checking one queue request against the revision it names. */
export type PreviewQueuePlan =
  | { readonly conflict: true }
  | { readonly conflict: false; readonly frozen: FrozenPreview };

/**
 * Plans one admission, in the documented order: the archived flag and the
 * current head of the saved board, the decoded board, then the submitted
 * visuals slot for slot against the saved assignment, then the style's own
 * rule, then the soundtrack against the saved one. Only input that matches
 * what the revision holds now is frozen; nothing mutable is re-resolved later.
 */
export function planPreviewQueue(
  admission: PreviewAdmission,
  request: QueuePreview,
): PreviewQueuePlan {
  if (admission.archived) return { conflict: true };
  if (admission.headRevisionId === null || !sameId(admission.headRevisionId, admission.revisionId)) {
    return { conflict: true };
  }
  if (admission.board === null) return { conflict: true };
  const visuals = savedVisuals(admission.savedSlots);
  if (!sameVisuals(request.visuals, visuals)) return { conflict: true };
  if (!styleAdmitsVisuals(admission.board.style, visuals, admission.visualMimes)) {
    return { conflict: true };
  }
  const soundtrack = admittedSoundtrack(admission, request.soundtrack);
  if (soundtrack === null) return { conflict: true };
  return {
    conflict: false,
    frozen: {
      board: previewBoard(admission.board),
      visuals,
      soundtrack,
      rendererVersion: PREVIEW_RENDERER_VERSION,
      key: previewKey(
        admission.topicId,
        admission.revisionId,
        PREVIEW_RENDERER_VERSION,
        visuals,
        soundtrack,
      ),
    },
  };
}

/** Whether a submitted visual tuple is the saved assignment slot for slot. */
export function sameVisuals(submitted: PreviewVisualIds, saved: PreviewVisualIds): boolean {
  for (let index = 0; index < NARRATION_BEATS.length; index += 1) {
    if (canonical(submitted[index]) !== canonical(saved[index])) return false;
  }
  return true;
}

/**
 * Whether one style may render these visuals: Color needs all five, and
 * Documentary needs real footage in each of the five beats. Simple draws a
 * heading over a solid field, so it accepts any slot, empty included. The
 * style never changes silently to another one.
 */
function styleAdmitsVisuals(
  style: Style,
  visuals: PreviewVisualIds,
  mimes: PreviewVisualMimes,
): boolean {
  if (style === "Simple") return true;
  for (let index = 0; index < NARRATION_BEATS.length; index += 1) {
    if (visuals[index] === null) return false;
    if (style === "Documentary" && mimes[index] !== "video/mp4") return false;
  }
  return true;
}

/**
 * The soundtrack one admission freezes, or null for a conflict. Supplied WAV
 * must be the assigned Audio slot and ignores narration choices entirely;
 * narration must be exactly the five selected ready takes in beat order; and
 * explicit silence names no source at all, so nothing of a soundtrack is read.
 */
function admittedSoundtrack(
  admission: PreviewAdmission,
  submitted: PreviewSoundtrack,
): PreviewSoundtrack | null {
  if (submitted.kind === "silent") return { kind: "silent" };
  if (submitted.kind === "wav") {
    const assigned = admission.savedSlots.Audio;
    if (assigned === null || !sameId(assigned, submitted.assetId)) return null;
    return { kind: "wav", assetId: assigned };
  }
  if (submitted.kind === "narration") {
    const taken: string[] = [];
    for (let index = 0; index < NARRATION_BEATS.length; index += 1) {
      const selection = admission.selections[index] ?? null;
      if (selection === null) return null;
      if (!selection.ready) return null;
      if (!sameId(selection.takeId, submitted.takeIds[index])) return null;
      taken.push(selection.takeId);
    }
    return { kind: "narration", takeIds: taken as PreviewSlots<string> };
  }
  return null;
}

/** Whether a running attempt's lease has stopped being live at `now`. */
export function previewLeaseExpired(leaseExpiresAt: Date | null, now: Date): boolean {
  return leaseExpiresAt === null || now.getTime() >= leaseExpiresAt.getTime();
}

/** One stored job as the exact public shape at `now`, detached from storage. */
export function projectPreviewJob(job: StoredPreviewJob, now: Date): PreviewJob {
  const base = {
    id: job.id,
    topicId: job.topicId,
    revisionId: job.revisionId,
    visuals: copyVisuals(job.visuals),
    soundtrack: copySoundtrack(job.soundtrack),
  };
  if (job.state === "failed") {
    if (job.error === null) {
      throw new TypeError(`Failed preview job ${job.id} has no error code`);
    }
    return { ...base, state: "failed", error: job.error };
  }
  if (job.state === "running") {
    const state = previewLeaseExpired(job.leaseExpiresAt, now) ? "interrupted" : "running";
    return { ...base, state, error: null };
  }
  if (job.error !== null) {
    throw new TypeError(`Preview job ${job.id} is ${job.state} with an error code`);
  }
  return { ...base, state: job.state, error: null };
}

/** A detached copy of the five visual ids. */
function copyVisuals(visuals: PreviewVisualIds): PreviewVisualIds {
  return [visuals[0], visuals[1], visuals[2], visuals[3], visuals[4]];
}

/** A detached copy of the soundtrack, so no caller can mutate stored state. */
function copySoundtrack(soundtrack: PreviewSoundtrack): PreviewSoundtrack {
  if (soundtrack.kind !== "narration") return { ...soundtrack };
  return { kind: "narration", takeIds: [...soundtrack.takeIds] as PreviewSlots<string> };
}

/** Everything one view projects from; both stores build the same shape. */
export interface PreviewViewProjection {
  /** The six saved slot values of the owned Video revision. */
  savedSlots: SavedSlots;
  /** The MIME type of each saved visual slot, null where the slot is empty. */
  visualMimes: PreviewVisualMimes;
  /** The revision's stored narration choices, at most one per beat. */
  selections: readonly StoredNarrationSelection[];
  /** Every stored job of the revision, in insertion order. */
  jobs: readonly StoredPreviewJob[];
  now: Date;
}

/**
 * Projects one revision's view: the confirmed inputs the studio may submit,
 * the latest job in insertion order, and the newest ready job so a failed
 * latest attempt never hides the preview that last played.
 */
export function projectPreviewView(projection: PreviewViewProjection): PreviewView {
  const latestJob = projection.jobs[projection.jobs.length - 1];
  const readyJob = [...projection.jobs].reverse().find((job) => job.state === "ready");
  return {
    visuals: savedVisuals(projection.savedSlots),
    visualMimes: [...projection.visualMimes] as PreviewVisualMimes,
    audioId: projection.savedSlots.Audio,
    selected: previewSelected(projection.selections),
    latest: latestJob === undefined ? null : projectPreviewJob(latestJob, projection.now),
    lastReady: readyJob === undefined ? null : projectPreviewJob(readyJob, projection.now),
  };
}
