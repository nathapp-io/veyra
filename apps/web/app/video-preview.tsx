"use client";

import { useToolEntry } from "./use-tool-entry";
import { useEffect, useRef, useState } from "react";
import type {
  CutBlocker,
  CutDecision,
  CutReview,
  PreviewJob,
  PreviewNarrationTakeIds,
  PreviewSelectedTakeIds,
  PreviewSoundtrack,
  PreviewView,
  PreviewVisualIds,
  PreviewVisualMimes,
  QueuePreview,
  Style,
} from "@veyra/contracts";
import { STORYBOARD_SCENE_NAMES, type Storyboard } from "./storyboard";
import { ReviewLaunch, type ReviewLaunchTarget } from "./review-launch";

/** The five beats a preview submission tuples from Hook through Takeaway. */
const BEATS = STORYBOARD_SCENE_NAMES;

const STATE_LABELS: Record<PreviewJob["state"], string> = {
  queued: "Queued",
  running: "Running",
  interrupted: "Interrupted",
  ready: "Ready",
  failed: "Failed",
};

const STATE_NAMES: readonly PreviewJob["state"][] = [
  "queued",
  "running",
  "interrupted",
  "ready",
  "failed",
];

const ERROR_CODES = ["media", "duration", "limit", "tooling", "worker"] as const;

const VISUAL_MIMES = ["image/png", "image/jpeg", "video/mp4"] as const;

const JOB_KEYS = [
  "id",
  "topicId",
  "revisionId",
  "visuals",
  "soundtrack",
  "state",
  "error",
];

const VIEW_KEYS = [
  "visuals",
  "visualMimes",
  "audioId",
  "selected",
  "latest",
  "lastReady",
];

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const UNAVAILABLE_MESSAGE =
  "The preview panel could not be confirmed. Refresh to check what is saved; nothing is queued again automatically.";
const REFRESH_MESSAGE =
  "The preview could not be refreshed. The last confirmed preview is still shown.";
const UNCONFIRMED_MESSAGE =
  "The saved inputs changed and the current preview snapshot could not be loaded. The retained result is unconfirmed; Refresh to confirm the current inputs before queueing a preview.";
const CONFLICT_MESSAGE =
  "The preview request was refused: the saved revision, visuals or soundtrack changed. Refresh to see what is saved.";
const AMBIGUOUS_MESSAGE =
  "The preview request could not be confirmed. Refresh reads the latest job but cannot prove delivery; retry the identical request explicitly.";
const AUDIO_MISSING_MESSAGE =
  "Assign a WAV file to the Audio slot in the media library to use supplied audio.";

const WRITE_TIMEOUT_MS = 20000;

type Phase = "closed" | "loading" | "ready" | "unknown";
type Pending = "" | "load" | "queue";
type Mode = "" | "silent" | "wav" | "narration";

type ReadResult =
  | { kind: "view"; view: PreviewView }
  | { kind: "failed" }
  | { kind: "stale" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every expected key is an own property and nothing else is present. */
function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const actual = Object.keys(value);
  return (
    actual.length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function isCanonicalUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function validVisuals(value: unknown): value is PreviewVisualIds {
  return (
    Array.isArray(value) &&
    value.length === BEATS.length &&
    value.every((slot) => slot === null || isCanonicalUuid(slot))
  );
}

function validVisualMimes(value: unknown): value is PreviewVisualMimes {
  return (
    Array.isArray(value) &&
    value.length === BEATS.length &&
    value.every(
      (mime) =>
        mime === null ||
        (typeof mime === "string" &&
          (VISUAL_MIMES as readonly string[]).includes(mime)),
    )
  );
}

function validSelected(value: unknown): value is PreviewSelectedTakeIds {
  return (
    Array.isArray(value) &&
    value.length === BEATS.length &&
    value.every((take) => take === null || isCanonicalUuid(take))
  );
}

/** The exact soundtrack variant a request or job names, and no other keys. */
function validSoundtrack(value: unknown): value is PreviewSoundtrack {
  if (!isRecord(value)) return false;
  if (value.kind === "silent") {
    return hasExactKeys(value, ["kind"]);
  }
  if (value.kind === "wav") {
    return (
      hasExactKeys(value, ["kind", "assetId"]) && isCanonicalUuid(value.assetId)
    );
  }
  if (value.kind === "narration") {
    return (
      hasExactKeys(value, ["kind", "takeIds"]) &&
      Array.isArray(value.takeIds) &&
      value.takeIds.length === BEATS.length &&
      value.takeIds.every((take) => isCanonicalUuid(take))
    );
  }
  return false;
}

/** A public preview job for exactly the requested topic and revision. */
function validJob(
  value: unknown,
  topicId: string,
  revisionId: string,
): value is PreviewJob {
  if (!isRecord(value) || !hasExactKeys(value, JOB_KEYS)) return false;
  if (!isCanonicalUuid(value.id)) return false;
  if (value.topicId !== topicId || value.revisionId !== revisionId) return false;
  if (!validVisuals(value.visuals)) return false;
  if (!validSoundtrack(value.soundtrack)) return false;
  const state = value.state;
  if (
    typeof state !== "string" ||
    !(STATE_NAMES as readonly string[]).includes(state)
  ) {
    return false;
  }
  if (state === "failed") {
    return (
      typeof value.error === "string" &&
      (ERROR_CODES as readonly string[]).includes(value.error)
    );
  }
  return value.error === null;
}

/** A complete unified snapshot of one saved revision's confirmed preview. */
function validView(
  value: unknown,
  topicId: string,
  revisionId: string,
): value is PreviewView {
  if (!isRecord(value) || !hasExactKeys(value, VIEW_KEYS)) return false;
  if (!validVisuals(value.visuals) || !validVisualMimes(value.visualMimes)) {
    return false;
  }
  // visualMimes mirrors visuals slot for slot: an empty slot has neither.
  const visuals = value.visuals;
  const mimes = value.visualMimes;
  for (const index of visuals.keys()) {
    if ((visuals[index] === null) !== (mimes[index] === null)) return false;
  }
  if (value.audioId !== null && !isCanonicalUuid(value.audioId)) return false;
  if (!validSelected(value.selected)) return false;
  if (
    value.latest !== null &&
    !validJob(value.latest, topicId, revisionId)
  ) {
    return false;
  }
  if (
    value.lastReady !== null &&
    !validJob(value.lastReady, topicId, revisionId)
  ) {
    return false;
  }
  if (value.lastReady !== null && value.lastReady.state !== "ready") {
    return false;
  }
  if (value.latest === null && value.lastReady !== null) return false;
  return true;
}

/** One saved preview's exact snapshots and current outcome routes. */
function previewUrl(topicId: string, revisionId: string): string {
  return `/api/topics/${encodeURIComponent(topicId)}/outputs/Video/revisions/${encodeURIComponent(revisionId)}/previews`;
}

function artifactUrl(base: string, jobId: string, kind: "video" | "captions"): string {
  return `${base}/${encodeURIComponent(jobId)}/${kind}`;
}

function sameOptionalId(left: string | null, right: string | null): boolean {
  if (left === null || right === null) return left === right;
  return left.toLowerCase() === right.toLowerCase();
}

function sameVisuals(left: PreviewVisualIds, right: PreviewVisualIds): boolean {
  return BEATS.every((_beat, index) =>
    sameOptionalId(left[index] ?? null, right[index] ?? null),
  );
}

function sameSoundtrack(
  left: PreviewSoundtrack,
  right: PreviewSoundtrack,
): boolean {
  if (left.kind === "silent") return right.kind === "silent";
  if (left.kind === "wav") {
    return right.kind === "wav" && sameOptionalId(left.assetId, right.assetId);
  }
  return (
    right.kind === "narration" &&
    BEATS.every((_beat, index) =>
      sameOptionalId(left.takeIds[index] ?? null, right.takeIds[index] ?? null),
    )
  );
}

/**
 * Whether a job's frozen effective inputs still match the confirmed snapshot.
 * Supplied WAV ignores narration choices and vice versa, and explicit silence
 * names no source, so only the inputs the job actually used are compared.
 */
function outdated(job: PreviewJob, snapshot: PreviewView): boolean {
  if (!sameVisuals(job.visuals, snapshot.visuals)) return true;
  const soundtrack = job.soundtrack;
  if (soundtrack.kind === "silent") return false;
  if (soundtrack.kind === "wav") {
    return !sameOptionalId(soundtrack.assetId, snapshot.audioId);
  }
  return !BEATS.every((_beat, index) =>
    sameOptionalId(soundtrack.takeIds[index] ?? null, snapshot.selected[index] ?? null),
  );
}

/** Whether the saved board's style admits the snapshot's visual slots. */
function visualsAdmitted(style: Style, snapshot: PreviewView): boolean {
  if (style === "Simple") return true;
  return BEATS.every((_beat, index) => {
    if (snapshot.visuals[index] === null) return false;
    return style !== "Documentary" || snapshot.visualMimes[index] === "video/mp4";
  });
}

/** The soundtrack a chosen mode names from the confirmed snapshot, if valid. */
function chosenSoundtrack(
  mode: Mode,
  snapshot: PreviewView,
): PreviewSoundtrack | null {
  if (mode === "silent") return { kind: "silent" };
  if (mode === "wav") {
    return snapshot.audioId === null
      ? null
      : { kind: "wav", assetId: snapshot.audioId };
  }
  if (mode === "narration") {
    if (snapshot.selected.some((take) => take === null)) return null;
    return {
      kind: "narration",
      takeIds: BEATS.map((_beat, index) => {
        const take = snapshot.selected[index] ?? null;
        if (take === null) throw Error("Narration take is missing");
        return take;
      }) as PreviewNarrationTakeIds,
    };
  }
  return null;
}

/** One fresh canonical lowercase v4 request ID. */
function randomUuid(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** How long a write may stay unanswered before it counts as uncertain. */
function writeTimeoutMs(): number {
  const configured = (
    window as Window & { __veyraPreviewTimeoutMs?: unknown }
  ).__veyraPreviewTimeoutMs;
  return typeof configured === "number" &&
    Number.isFinite(configured) &&
    configured > 0
    ? configured
    : WRITE_TIMEOUT_MS;
}

/** Parse one GET P envelope at status 200, or throw. */
async function readView(
  response: Response,
  topicId: string,
  revisionId: string,
): Promise<PreviewView> {
  if (response.status !== 200) throw Error("Preview read rejected");
  const body: unknown = await response.json();
  if (
    !isRecord(body) ||
    !hasExactKeys(body, ["ret", "data"]) ||
    body.ret !== 0 ||
    !validView(body.data, topicId, revisionId)
  ) {
    throw Error("Invalid preview response");
  }
  return body.data;
}

/** Parse one POST P envelope at status 200, or throw. */
async function readJob(
  response: Response,
  topicId: string,
  revisionId: string,
): Promise<PreviewJob> {
  if (response.status !== 200) throw Error("Preview queue rejected");
  const body: unknown = await response.json();
  if (
    !isRecord(body) ||
    !hasExactKeys(body, ["ret", "data"]) ||
    body.ret !== 0 ||
    !validJob(body.data, topicId, revisionId)
  ) {
    throw Error("Invalid preview job response");
  }
  return body.data;
}

/** The exact keys of one per-job cut review projection. */
const REVIEW_KEYS = [
  "topicId",
  "revisionId",
  "jobId",
  "decision",
  "canDecide",
  "canExport",
  "blockedBy",
];

/** The blockers a ready cut may report, in the server's priority order. */
const CUT_BLOCKERS: readonly CutBlocker[] = [
  "archived",
  "superseded",
  "evidence",
  "script",
  "inputs",
  "artifacts",
];

const BLOCKED_MESSAGES: Record<CutBlocker, string> = {
  archived: "This topic is archived, so its cut can no longer be decided or exported.",
  superseded: "A newer ready cut or a newer saved revision superseded this cut.",
  evidence: "A linked evidence brief is flagged for recheck, so this cut is blocked.",
  script: "The saved script is not approved, so this cut cannot be decided or exported.",
  inputs: "The saved inputs changed after this cut was rendered.",
  artifacts: "This cut is missing usable video or caption artifacts.",
};

const CUT_NOTE_LIMIT = 500;
const MAX_POSITION_MS = 2_147_483_647;

const REVIEW_UNAVAILABLE_MESSAGE =
  "The cut review is unavailable. The player still works; Refresh preview to check the review again.";
const REVIEW_INVALID_MESSAGE =
  "The cut review response could not be confirmed. Refresh preview to check the review before deciding.";
const REVIEW_CONFLICT_MESSAGE =
  "The cut decision was refused: the cut changed or was already decided. Refresh preview to see the current review before deciding again.";
const REVIEW_UNCERTAIN_MESSAGE =
  "The cut decision could not be confirmed. Refresh preview to check the current review; it is not sent again automatically.";
const REVIEW_POSITION_MESSAGE =
  "The feedback position is outside the cut's caption timeline. Recapture a position inside the cut and try again.";
const APPROVAL_CONFIRM_LABEL = "Approve cut";

function isCutBlocker(value: unknown): value is CutBlocker {
  return (
    typeof value === "string" &&
    (CUT_BLOCKERS as readonly string[]).includes(value)
  );
}

/** One exact decision variant with no extra field. */
function validCutDecision(value: unknown): value is CutDecision {
  if (!isRecord(value)) return false;
  if (value.status === "Approved") {
    return hasExactKeys(value, ["status"]);
  }
  if (value.status !== "Changes requested") return false;
  if (!hasExactKeys(value, ["status", "note", "positionMs"])) return false;
  if (typeof value.note !== "string" || value.note !== value.note.trim()) {
    return false;
  }
  if (!validCutNote(value.note)) return false;
  const position = value.positionMs;
  return (
    typeof position === "number" &&
    Number.isInteger(position) &&
    position >= 0 &&
    position <= MAX_POSITION_MS
  );
}

/**
 * One complete cut review for exactly the requested cut. The capability flags
 * must agree with the blocker and decision they accompany, so a disagreeing
 * answer can never enable an action.
 */
function validCutReview(
  value: unknown,
  topicId: string,
  revisionId: string,
  jobId: string,
): value is CutReview {
  if (!isRecord(value) || !hasExactKeys(value, REVIEW_KEYS)) return false;
  if (
    value.topicId !== topicId ||
    value.revisionId !== revisionId ||
    value.jobId !== jobId
  ) {
    return false;
  }
  if (typeof value.canDecide !== "boolean" || typeof value.canExport !== "boolean") {
    return false;
  }
  if (value.blockedBy !== null && !isCutBlocker(value.blockedBy)) return false;
  let decision: CutDecision | null;
  if (value.decision === null) decision = null;
  else if (validCutDecision(value.decision)) decision = value.decision;
  else return false;
  if (value.blockedBy !== null) {
    return value.canDecide === false && value.canExport === false;
  }
  const expectedCanDecide = decision === null;
  const expectedCanExport = decision !== null && decision.status === "Approved";
  return (
    value.canDecide === expectedCanDecide &&
    value.canExport === expectedCanExport
  );
}

/** Parse one review envelope for exactly the requested cut. */
function parseCutReview(
  body: unknown,
  topicId: string,
  revisionId: string,
  jobId: string,
): CutReview | null {
  if (
    !isRecord(body) ||
    !hasExactKeys(body, ["ret", "data"]) ||
    body.ret !== 0 ||
    !validCutReview(body.data, topicId, revisionId, jobId)
  ) {
    return null;
  }
  return body.data;
}

/** One review route address for a specific ready job. */
function reviewUrl(
  topicId: string,
  revisionId: string,
  jobId: string,
): string {
  return `${previewUrl(topicId, revisionId)}/${encodeURIComponent(jobId)}/review`;
}

/** The two artifacts one approved cut may export. */
type CutExportKind = "video" | "captions";

/** The expected MIME essence and attachment extension of each export. */
const CUT_EXPORTS: Record<
  CutExportKind,
  { readonly mime: string; readonly extension: string }
> = {
  video: { mime: "video/mp4", extension: "mp4" },
  captions: { mime: "text/vtt", extension: "vtt" },
};

const EXPORT_CONFLICT_MESSAGE =
  "The export was refused: the cut is no longer approved or eligible. Refresh preview to check the current cut before downloading again.";
const EXPORT_INVALID_MESSAGE =
  "The export response could not be confirmed. Refresh preview to check the cut before downloading again.";
const EXPORT_UNCERTAIN_MESSAGE =
  "The export could not be confirmed. Refresh preview to check the cut; it is not retried automatically.";

/** One export route address for a specific ready job. */
function exportUrl(
  topicId: string,
  revisionId: string,
  jobId: string,
  kind: CutExportKind,
): string {
  return `${previewUrl(topicId, revisionId)}/${encodeURIComponent(jobId)}/export/${kind}`;
}

/** The exact attachment filename a cut export response must carry. */
function attachmentFilename(header: string | null): string | null {
  if (header === null) return null;
  const match = /^attachment;\s*filename="([^"]+)"$/i.exec(header.trim());
  return match === null ? null : (match[1] ?? null);
}

/** A Content-Type header's essence, without its parameters. */
function mediaEssence(header: string | null): string {
  if (header === null) return "";
  return (header.split(";", 1)[0] ?? "").trim().toLowerCase();
}

/** Whether one loaded projection admits an approved export. */
function reviewAllowsExport(review: CutReview | null): boolean {
  return (
    review !== null &&
    review.blockedBy === null &&
    review.canExport &&
    review.decision !== null &&
    review.decision.status === "Approved"
  );
}

/** A nonnegative millisecond position as mm:ss.SSS. */
function formatCutTime(ms: number): string {
  const safe = Math.max(0, Math.trunc(ms));
  const minutes = Math.floor(safe / 60000);
  const seconds = Math.floor((safe % 60000) / 1000);
  const millis = safe % 1000;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

/** The frozen soundtrack a ready job used, in readable text. */
function soundtrackLabel(soundtrack: PreviewSoundtrack): string {
  if (soundtrack.kind === "silent") return "Silent";
  if (soundtrack.kind === "wav") {
    return `Supplied WAV audio (${soundtrack.assetId})`;
  }
  return `Narration takes (${soundtrack.takeIds.length})`;
}

/** Whether every UTF-16 code unit belongs to a well-formed code point pair. */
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

/** Whether one trimmed feedback note is inside the wire limits. */
function validCutNote(note: string): boolean {
  // PostgreSQL TEXT cannot store NUL, and ill-formed UTF-16 cannot round-trip
  // through its UTF-8 text: match the server's validation before submitting.
  if (note.includes("\u0000") || !isWellFormedUnicode(note)) return false;
  const points = Array.from(note).length;
  return points >= 1 && points <= CUT_NOTE_LIMIT;
}

/** A cut's visible status, separate from the saved script status. */
function cutStatusLabel(review: CutReview | null, failed: boolean): string {
  if (review === null) return failed ? "Unavailable" : "Checking";
  if (review.blockedBy !== null) {
    return review.decision === null
      ? `Blocked (${review.blockedBy})`
      : `${review.decision.status} · Blocked (${review.blockedBy})`;
  }
  return review.decision === null ? "Undecided" : review.decision.status;
}

/** One in-progress feedback capture bound to the cut it was opened on. */
type CutFeedback = {
  jobId: string;
  positionMs: number;
  note: string;
  /** The exact review projection frozen when the feedback opened. */
  review: CutReview;
  /** The revision number frozen with that projection. */
  revisionNumber: number;
};

/**
 * Private previews of one saved Video revision. The panel is mounted beside
 * the saved storyboard, loads only when the creator opens it, reads one
 * unified server snapshot of the confirmed inputs and the latest outcome,
 * queues only an explicit soundtrack from that snapshot and plays the newest
 * ready job. An ambiguous write is never resent on its own: only an explicit
 * replay of its identical body resolves it, while a confirmed failure needs a
 * new request ID.
 *
 * Beneath the player, the newest ready cut's review is read separately for
 * that exact job. Decisions stay disabled until loaded media, a current valid
 * projection for the displayed job and an unblocked undecided cut all agree.
 * Feedback pauses and freezes the playback position; approval is confirmed
 * against the displayed cut. A conflict or uncertain answer locks decisions
 * until an explicit manual refresh reads the review again.
 */
export function VideoPreview({
  autoOpen = false,
  topicId,
  revisionId,
  revisionNumber,
  scriptStatus = "Draft",
  storyboard,
  inputsVersion = 0,
  reviewVersion = 0,
  onChangeStyle,
}: {
  autoOpen?: boolean;
  topicId: string;
  revisionId: string;
  /** The saved revision number shown beside the cut review. */
  revisionNumber: number;
  /** The saved script's recorded status, shown in text. */
  scriptStatus?: string;
  /** The saved board whose style decides which visual slots are admissible. */
  storyboard: Storyboard;
  /** Increments after a confirmed sibling media or narration input change. */
  inputsVersion?: number;
  /** Increments after a confirmed saved script decision. */
  reviewVersion?: number;
  /** Apply an explicit treatment change to the editor's unsaved draft. */
  onChangeStyle?: (style: Style) => void;
}) {
  const [phase, setPhase] = useState<Phase>("closed");
  const [view, setView] = useState<PreviewView | null>(null);
  const [mode, setMode] = useState<Mode>("");
  const [pending, setPending] = useState<Pending>("");
  const [problem, setProblem] = useState("");
  const [uncertain, setUncertain] = useState<QueuePreview | null>(null);
  // The retained snapshot was loaded for an earlier inputsVersion and the
  // reload after a confirmed input change failed, so it cannot authorise a
  // new queue until a read for the current inputs succeeds.
  const [unconfirmed, setUnconfirmed] = useState(false);

  // The separate per-job review of the newest ready cut.
  const [review, setReview] = useState<CutReview | null>(null);
  const [reviewJobId, setReviewJobId] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState("");
  const [reviewLockJobId, setReviewLockJobId] = useState<string | null>(null);
  const [reviewWriting, setReviewWriting] = useState(false);
  const [approveJobId, setApproveJobId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<CutFeedback | null>(null);
  const [mediaJobId, setMediaJobId] = useState<string | null>(null);
  const [mediaLoaded, setMediaLoaded] = useState(false);

  // One approved cut export at a time: a validated response is saved, a
  // refusal or untrusted answer locks both downloads until a manual refresh.
  const [exporting, setExporting] = useState<CutExportKind | "">("");
  const [exportError, setExportError] = useState("");
  const [exportLockJobId, setExportLockJobId] = useState<string | null>(null);

  // Synchronous guards: a second activation before React commits sends
  // nothing, and a response from a superseded read or revision is dropped.
  const mountRef = useRef(0);
  const busyRef = useRef<"" | "load" | "queue">("");
  const activeRef = useRef(0);
  const requestRef = useRef(0);
  const queueRef = useRef(0);
  const viewRef = useRef<PreviewView | null>(view);
  const uncertainRef = useRef<QueuePreview | null>(uncertain);
  const phaseRef = useRef<Phase>(phase);
  const inputsVersionRef = useRef(inputsVersion);
  const reviewVersionRef = useRef(reviewVersion);
  const reloadRequestedRef = useRef(false);
  const unconfirmedRef = useRef(unconfirmed);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const reviewRef = useRef<CutReview | null>(review);
  const reviewJobRef = useRef<string | null>(reviewJobId);
  // One shared generation coordinates review reads, decision writes and input
  // invalidations: whichever starts or invalidates last decides what may
  // apply, so a late read can never overwrite a newer write acknowledgement
  // and a late acknowledgement can never replace a fresh projection.
  const reviewTokenRef = useRef(0);
  // Write identity only governs the synchronous writing lock's cleanup, so an
  // invalidated write still releases it when it settles.
  const reviewWriteSeqRef = useRef(0);
  const deferredReviewRef = useRef<{ jobId: string; manual: boolean } | null>(
    null,
  );
  const reviewLockRef = useRef<string | null>(reviewLockJobId);
  const reviewWritingRef = useRef(false);
  const feedbackRef = useRef<CutFeedback | null>(feedback);
  const displayedJobRef = useRef<string | null>(null);
  const mediaLoadedRef = useRef(false);
  const exportingRef = useRef<CutExportKind | "">("");
  const exportTokenRef = useRef(0);
  const exportLockRef = useRef<string | null>(null);
  viewRef.current = view;
  uncertainRef.current = uncertain;
  phaseRef.current = phase;
  unconfirmedRef.current = unconfirmed;
  reviewRef.current = review;
  reviewJobRef.current = reviewJobId;
  reviewLockRef.current = reviewLockJobId;
  reviewWritingRef.current = reviewWriting;
  feedbackRef.current = feedback;
  displayedJobRef.current = view?.lastReady?.id ?? null;
  mediaLoadedRef.current = mediaLoaded;
  exportingRef.current = exporting;
  exportLockRef.current = exportLockJobId;

  const identity = `${topicId}:${revisionId}`;

  /** Claim the single busy slot for one operation. */
  function beginBusy(kind: "load" | "queue"): number {
    const token = activeRef.current + 1;
    activeRef.current = token;
    busyRef.current = kind;
    setPending(kind);
    return token;
  }

  /** Release the busy slot only if this operation still owns it. */
  function endBusy(token: number): void {
    if (activeRef.current !== token) return;
    activeRef.current += 1;
    busyRef.current = "";
    setPending("");
  }

  useEffect(() => {
    // Another saved revision is another preview: the prior snapshot, choice
    // and in-flight answers belong to it and are dropped here.
    mountRef.current += 1;
    activeRef.current += 1;
    busyRef.current = "";
    requestRef.current += 1;
    queueRef.current += 1;
    viewRef.current = null;
    uncertainRef.current = null;
    reloadRequestedRef.current = false;
    unconfirmedRef.current = false;
    reviewTokenRef.current += 1;
    reviewWriteSeqRef.current += 1;
    deferredReviewRef.current = null;
    reviewRef.current = null;
    reviewJobRef.current = null;
    reviewLockRef.current = null;
    reviewWritingRef.current = false;
    feedbackRef.current = null;
    displayedJobRef.current = null;
    mediaLoadedRef.current = false;
    setPhase("closed");
    setView(null);
    setMode("");
    setPending("");
    setProblem("");
    setUncertain(null);
    setUnconfirmed(false);
    setReview(null);
    setReviewJobId(null);
    setReviewError("");
    setReviewLockJobId(null);
    setReviewWriting(false);
    setApproveJobId(null);
    setFeedback(null);
    setMediaJobId(null);
    setMediaLoaded(false);
    exportTokenRef.current += 1;
    exportingRef.current = "";
    exportLockRef.current = null;
    setExporting("");
    setExportError("");
    setExportLockJobId(null);
    return () => {
      mountRef.current += 1;
    };
  }, [identity]);

  /** Fetch the unified snapshot; only a validated answer is a view. */
  async function loadView(): Promise<ReadResult> {
    const mount = mountRef.current;
    const token = requestRef.current + 1;
    requestRef.current = token;
    const current = () =>
      mountRef.current === mount && requestRef.current === token;
    try {
      const response = await fetch(previewUrl(topicId, revisionId), {
        cache: "no-store",
      });
      if (!current()) return { kind: "stale" };
      if (response.status !== 200) return { kind: "failed" };
      const next = await readView(response, topicId, revisionId);
      if (!current()) return { kind: "stale" };
      return { kind: "view", view: next };
    } catch {
      return current() ? { kind: "failed" } : { kind: "stale" };
    }
  }

  type ViewTrigger = "open" | "input" | "refresh" | "internal";

  /**
   * Cancel an in-flight export because the inputs it was approved against
   * became stale, without clearing a recorded failure lock for the same cut.
   */
  function cancelExport() {
    exportTokenRef.current += 1;
    exportingRef.current = "";
    setExporting("");
  }

  /** Drop every export belonging to a cut that is no longer displayed. */
  function resetExport() {
    cancelExport();
    exportLockRef.current = null;
    setExportError("");
    setExportLockJobId(null);
  }

  /** Drop every review belonging to a cut that is no longer displayed. */
  function clearReview() {
    reviewTokenRef.current += 1;
    reviewRef.current = null;
    reviewJobRef.current = null;
    reviewLockRef.current = null;
    reviewWriteSeqRef.current += 1;
    deferredReviewRef.current = null;
    reviewWritingRef.current = false;
    feedbackRef.current = null;
    setReview(null);
    setReviewJobId(null);
    setReviewError("");
    setReviewLockJobId(null);
    setReviewWriting(false);
    setApproveJobId(null);
    setFeedback(null);
    resetExport();
  }

  /**
   * Invalidate the review projection of a previous input snapshot immediately:
   * outstanding review reads and decision acknowledgements no longer describe
   * the current inputs, while playback, an open feedback draft and any recorded
   * decision or export failure lock for the displayed cut remain. Pending
   * exports are cancelled because their approval belongs to the old inputs; a
   * failure lock clears only after a successful manual refresh or a job change.
   */
  function invalidateReviewForInputs() {
    reviewTokenRef.current += 1;
    deferredReviewRef.current = null;
    reviewRef.current = null;
    reviewJobRef.current = null;
    setReview(null);
    setReviewJobId(null);
    if (reviewLockRef.current === null) setReviewError("");
    setApproveJobId(null);
    cancelExport();
  }

  /**
   * Start or defer the review read of one visible ready cut. While a decision
   * write is pending its acknowledgement must settle first, so an input-driven
   * read cannot observe a pre-write projection and overwrite it later.
   */
  function requestReview(jobId: string, manual: boolean): void {
    if (reviewWritingRef.current) {
      const held = deferredReviewRef.current;
      deferredReviewRef.current = {
        jobId,
        manual: manual || (held?.manual ?? false),
      };
      return;
    }
    deferredReviewRef.current = null;
    void loadReview(jobId, manual);
  }

  /** Run a review read that waited for a decision write to settle. */
  function flushDeferredReview(): void {
    const deferred = deferredReviewRef.current;
    if (deferred === null) return;
    deferredReviewRef.current = null;
    if (reviewWritingRef.current) {
      deferredReviewRef.current = deferred;
      return;
    }
    if (phaseRef.current !== "ready") return;
    const job = viewRef.current?.lastReady?.id ?? null;
    if (job === null || job !== deferred.jobId) return;
    void loadReview(job, deferred.manual);
  }

  /**
   * Read the separate review of one visible ready cut. The request belongs to
   * that exact job and to this mounted revision; a late answer after a cut
   * change or navigation never reaches the controls. Only an explicit manual
   * refresh clears a decision lock.
   */
  async function loadReview(jobId: string, manual: boolean): Promise<void> {
    const mount = mountRef.current;
    const token = reviewTokenRef.current + 1;
    reviewTokenRef.current = token;
    const current = () =>
      mountRef.current === mount &&
      reviewTokenRef.current === token &&
      displayedJobRef.current === jobId;
    reviewRef.current = null;
    reviewJobRef.current = null;
    setReview(null);
    setReviewJobId(null);
    if (reviewLockRef.current !== jobId) setReviewError("");
    setApproveJobId(null);
    try {
      const response = await fetch(reviewUrl(topicId, revisionId, jobId), {
        cache: "no-store",
      });
      if (!current()) return;
      if (response.status !== 200) {
        if (reviewLockRef.current !== jobId) {
          setReviewError(REVIEW_UNAVAILABLE_MESSAGE);
        }
        return;
      }
      const body: unknown = await response.json().catch(() => null);
      if (!current()) return;
      const next = parseCutReview(body, topicId, revisionId, jobId);
      if (next === null) {
        if (reviewLockRef.current !== jobId) {
          setReviewError(REVIEW_INVALID_MESSAGE);
        }
        return;
      }
      reviewRef.current = next;
      reviewJobRef.current = jobId;
      if (manual && reviewLockRef.current === jobId) {
        reviewLockRef.current = null;
        setReviewLockJobId(null);
      }
      if (manual) {
        // Only an explicit manual refresh clears an export lock or failure.
        exportLockRef.current = null;
        setExportLockJobId(null);
        setExportError("");
      }
      setReview(next);
      setReviewJobId(jobId);
      // A recorded failure lock keeps its own message until the manual refresh
      // that clears the lock; a fresh projection alone never clears it.
      if (reviewLockRef.current !== jobId) setReviewError("");
    } catch {
      if (!current()) return;
      if (reviewLockRef.current !== jobId) {
        setReviewError(REVIEW_UNAVAILABLE_MESSAGE);
      }
    }
  }

  /**
   * Adopt one confirmed snapshot. A read never resolves an uncertain write.
   * The review of a visible ready cut is read on open, manual refresh, input
   * refresh and a job change, and nowhere else.
   */
  function applyView(next: PreviewView, trigger: ViewTrigger = "internal") {
    const previousJob = viewRef.current?.lastReady?.id ?? null;
    viewRef.current = next;
    displayedJobRef.current = next.lastReady?.id ?? null;
    unconfirmedRef.current = false;
    setView(next);
    setUnconfirmed(false);
    setPhase("ready");
    const nextJob = next.lastReady?.id ?? null;
    if (nextJob === null) {
      clearReview();
      return;
    }
    const jobChanged = nextJob !== previousJob;
    if (jobChanged) {
      reviewTokenRef.current += 1;
      reviewLockRef.current = null;
      reviewWriteSeqRef.current += 1;
      deferredReviewRef.current = null;
      reviewWritingRef.current = false;
      feedbackRef.current = null;
      setReview(null);
      setReviewJobId(null);
      setReviewError("");
      setReviewLockJobId(null);
      setReviewWriting(false);
      setApproveJobId(null);
      setFeedback(null);
      resetExport();
    }
    if (trigger === "refresh") {
      requestReview(nextJob, true);
      return;
    }
    if (trigger === "open" || trigger === "input" || jobChanged) {
      requestReview(nextJob, false);
    }
  }

  /** Reload the snapshot after a sibling confirmed a changed input. */
  async function reloadForInputs() {
    const mount = mountRef.current;
    const op = beginBusy("load");
    try {
      const result = await loadView();
      if (mountRef.current !== mount) return;
      if (result.kind === "view") {
        applyView(result.view, "input");
        setProblem("");
      } else if (result.kind === "failed") {
        if (viewRef.current === null) {
          setPhase("unknown");
          setProblem(UNAVAILABLE_MESSAGE);
        } else {
          unconfirmedRef.current = true;
          setUnconfirmed(true);
          setProblem(UNCONFIRMED_MESSAGE);
        }
      }
    } finally {
      if (mountRef.current === mount) endBusy(op);
    }
  }

  useEffect(() => {
    if (inputsVersionRef.current === inputsVersion) return;
    inputsVersionRef.current = inputsVersion;
    // Every snapshot read and review read started before this confirmed input
    // change is stale, and no older review may authorize an action any more.
    requestRef.current += 1;
    invalidateReviewForInputs();
    if (phaseRef.current === "closed") return;
    if (busyRef.current === "queue") {
      reloadRequestedRef.current = true;
      return;
    }
    reloadRequestedRef.current = false;
    void reloadForInputs();
    // The version prop is the signal; refs hold the latest state.
  }, [inputsVersion]);

  useEffect(() => {
    if (reviewVersionRef.current === reviewVersion) return;
    reviewVersionRef.current = reviewVersion;
    // A confirmed saved script decision changes cut eligibility: read the
    // visible ready cut's review again without queueing any preview.
    if (phaseRef.current !== "ready") return;
    const job = viewRef.current?.lastReady?.id ?? null;
    if (job === null) return;
    requestReview(job, false);
  }, [reviewVersion]);

  async function open() {
    if (phase !== "closed" || busyRef.current !== "") return;
    const mount = mountRef.current;
    const op = beginBusy("load");
    setPhase("loading");
    setProblem("");
    try {
      const result = await loadView();
      if (mountRef.current !== mount) return;
      if (result.kind === "view") {
        applyView(result.view, "open");
        setProblem("");
      } else if (result.kind === "failed") {
        setPhase("unknown");
        setProblem(UNAVAILABLE_MESSAGE);
      }
    } finally {
      if (mountRef.current === mount) endBusy(op);
    }
  }

  async function refreshPreview() {
    if (
      busyRef.current !== "" ||
      phase === "closed" ||
      phase === "loading" ||
      reviewWritingRef.current
    ) {
      return;
    }
    const mount = mountRef.current;
    const op = beginBusy("load");
    try {
      const result = await loadView();
      if (mountRef.current !== mount) return;
      if (result.kind === "view") {
        applyView(result.view, "refresh");
        setProblem("");
      } else if (result.kind === "failed") {
        setProblem(
          viewRef.current === null
            ? UNAVAILABLE_MESSAGE
            : unconfirmedRef.current
              ? UNCONFIRMED_MESSAGE
              : REFRESH_MESSAGE,
        );
      }
    } finally {
      if (mountRef.current === mount) endBusy(op);
    }
  }

  /**
   * Send one queue body. A validated job is adopted; a definitive refusal is
   * refreshed; an ambiguous outcome keeps the exact body and requires an
   * explicit replay of that same body to resolve.
   */
  async function submit(body: QueuePreview) {
    if (busyRef.current !== "") return;
    const mount = mountRef.current;
    const op = beginBusy("queue");
    setProblem("");
    const token = queueRef.current + 1;
    queueRef.current = token;
    const current = () =>
      mountRef.current === mount && queueRef.current === token;
    let outcome: "queued" | "refused" | "uncertain" = "uncertain";
    let job: PreviewJob | null = null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), writeTimeoutMs());
    try {
      const response = await fetch(previewUrl(topicId, revisionId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: controller.signal,
      });
      if (!current()) return;
      if (response.status >= 400 && response.status < 500) {
        outcome = "refused";
      } else if (response.status === 200) {
        try {
          const accepted = await readJob(response, topicId, revisionId);
          if (!current()) return;
          if (
            sameVisuals(accepted.visuals, body.visuals) &&
            sameSoundtrack(accepted.soundtrack, body.soundtrack)
          ) {
            job = accepted;
            outcome = "queued";
          } else {
            outcome = "uncertain";
          }
        } catch {
          outcome = "uncertain";
        }
      } else {
        outcome = "uncertain";
      }
    } catch {
      outcome = "uncertain";
    } finally {
      clearTimeout(timer);
    }
    if (!current()) return;
    try {
      if (outcome === "queued" && job !== null) {
        const accepted = job;
        uncertainRef.current = null;
        setUncertain(null);
        const held = viewRef.current;
        if (held !== null) {
          applyView(
            {
              ...held,
              latest: accepted,
              lastReady:
                accepted.state === "ready" ? accepted : held.lastReady,
            },
            "internal",
          );
        }
        setProblem("");
        return;
      }
      if (outcome === "refused") {
        uncertainRef.current = null;
        setUncertain(null);
        const result = await loadView();
        if (!current()) return;
        if (result.kind === "view") applyView(result.view, "internal");
        setProblem(CONFLICT_MESSAGE);
        return;
      }
      // The job may or may not exist: read the latest outcome for the creator,
      // but never resend the body on our own.
      uncertainRef.current = body;
      setUncertain(body);
      const result = await loadView();
      if (!current()) return;
      if (result.kind === "view") applyView(result.view, "internal");
      setProblem(AMBIGUOUS_MESSAGE);
    } finally {
      if (mountRef.current === mount) {
        endBusy(op);
        if (
          reloadRequestedRef.current &&
          phaseRef.current !== "closed" &&
          busyRef.current === ""
        ) {
          reloadRequestedRef.current = false;
          void reloadForInputs();
        }
      }
    }
  }

  /** Queue a new request with a fresh ID from the confirmed snapshot. */
  function queuePreview() {
    if (busyRef.current !== "" || phase !== "ready" || view === null) return;
    if (pending !== "" || uncertainRef.current !== null) return;
    if (unconfirmed || unconfirmedRef.current) return;
    if (!visualsAdmitted(storyboard.style, view)) return;
    const soundtrack = chosenSoundtrack(mode, view);
    if (soundtrack === null) return;
    const body: QueuePreview = {
      requestId: randomUuid(),
      visuals: [...view.visuals] as PreviewVisualIds,
      soundtrack,
    };
    void submit(body);
  }

  /** Replay the exact uncertain body: same request ID and same payload. */
  function replayUncertain() {
    if (busyRef.current !== "" || uncertainRef.current === null) return;
    void submit(uncertainRef.current);
  }

  /** Note loaded media metadata for the displayed cut. */
  function noteMediaReady() {
    const video = videoRef.current;
    const job = displayedJobRef.current;
    if (video === null || job === null) return;
    if (
      video.readyState >= 1 &&
      Number.isFinite(video.duration) &&
      video.duration > 0
    ) {
      mediaLoadedRef.current = true;
      setMediaJobId(job);
      setMediaLoaded(true);
    }
  }

  /** A new or emptied source has no usable metadata until it loads again. */
  function resetMedia() {
    mediaLoadedRef.current = false;
    setMediaLoaded(false);
    setMediaJobId(null);
  }

  /** The current playback position rounded to the nearest millisecond. */
  function currentPositionMs(): number {
    const video = videoRef.current;
    const seconds = video?.currentTime;
    if (typeof seconds !== "number" || !Number.isFinite(seconds)) return 0;
    const ms = Math.round(Math.max(0, seconds) * 1000);
    return Math.min(MAX_POSITION_MS, ms);
  }

  /** An integer millisecond inside the loaded cut's timeline. */
  function positionInTimeline(positionMs: number): boolean {
    if (
      !Number.isInteger(positionMs) ||
      positionMs < 0 ||
      positionMs > MAX_POSITION_MS
    ) {
      return false;
    }
    const video = videoRef.current;
    if (
      video !== null &&
      Number.isFinite(video.duration) &&
      video.duration > 0
    ) {
      return positionMs <= Math.round(video.duration * 1000);
    }
    return true;
  }

  function updateFeedback(next: CutFeedback | null): void {
    feedbackRef.current = next;
    setFeedback(next);
  }

  /** The validated review belonging to one displayed job, if loaded. */
  function reviewFor(jobId: string): CutReview | null {
    return reviewJobRef.current === jobId ? reviewRef.current : null;
  }

  /** The current displayed cut can accept an undecided review action. */
  function decisionsAllowed(jobId: string): boolean {
    const current = reviewFor(jobId);
    return (
      current !== null &&
      current.blockedBy === null &&
      current.decision === null &&
      current.canDecide &&
      !unconfirmedRef.current &&
      inputsVersionRef.current === inputsVersion &&
      reviewLockRef.current !== jobId &&
      !reviewWritingRef.current &&
      pending === "" &&
      mediaLoaded &&
      mediaJobId === jobId
    );
  }

  /** Pause playback and freeze one feedback snapshot for this cut. */
  function openFeedback() {
    const job = displayedJobRef.current;
    if (job === null || !decisionsAllowed(job)) return;
    // An open draft is never replaced by reopening the form: its captured
    // position and note stay intact until explicitly cancelled or submitted.
    if (feedbackRef.current !== null) return;
    if (approveJobId !== null) return;
    const current = reviewFor(job);
    const video = videoRef.current;
    if (current === null || video === null) return;
    video.pause();
    setApproveJobId(null);
    updateFeedback({
      jobId: job,
      positionMs: currentPositionMs(),
      note: "",
      review: current,
      revisionNumber,
    });
  }

  /** Read the current position again into the open feedback form. */
  function recaptureFeedback() {
    const held = feedbackRef.current;
    const job = displayedJobRef.current;
    if (held === null || job === null || held.jobId !== job) return;
    if (!mediaLoaded || mediaJobId !== job || reviewWritingRef.current) return;
    const video = videoRef.current;
    if (video === null) return;
    video.pause();
    updateFeedback({ ...held, positionMs: currentPositionMs() });
  }

  function editFeedbackNote(value: string) {
    const held = feedbackRef.current;
    if (held === null) return;
    updateFeedback({ ...held, note: value });
  }

  function cancelFeedback() {
    if (reviewWritingRef.current) return;
    updateFeedback(null);
  }

  /** Ask for explicit confirmation against the displayed cut alone. */
  function openApproval() {
    const job = displayedJobRef.current;
    if (job === null || !decisionsAllowed(job)) return;
    // Keep an open feedback draft intact: cancelling the confirmation restores
    // it exactly as the creator left it.
    setApproveJobId(job);
  }

  function cancelApproval() {
    if (reviewWritingRef.current) return;
    setApproveJobId(null);
  }

  /** Seek the loaded player back to a saved feedback position. */
  function seekSavedFeedback(positionMs: number) {
    const video = videoRef.current;
    const job = displayedJobRef.current;
    if (video === null || job === null) return;
    if (!mediaLoaded || mediaJobId !== job) return;
    video.currentTime = positionMs / 1000;
  }

  type DecisionOutcome = "ok" | "conflict" | "invalid" | "uncertain";

  /**
   * Send one decision to the displayed cut. Only a validated 201 whose exact
   * identity, flags and recorded decision match the submission is accepted.
   * A 409, timeout, malformed or mismatching answer locks decisions for that
   * cut until an explicit manual refresh reads a valid projection again.
   */
  async function sendCutDecision(
    jobId: string,
    body: CutDecision,
    matches: (accepted: CutReview) => boolean,
  ): Promise<void> {
    if (reviewWritingRef.current) return;
    if (unconfirmedRef.current) return;
    if (displayedJobRef.current !== jobId) return;
    if (reviewLockRef.current === jobId) return;
    const mount = mountRef.current;
    const writeSeq = reviewWriteSeqRef.current + 1;
    reviewWriteSeqRef.current = writeSeq;
    const writeToken = reviewTokenRef.current + 1;
    reviewTokenRef.current = writeToken;
    reviewWritingRef.current = true;
    setReviewWriting(true);
    setReviewError("");
    const stillDisplayed = () =>
      mountRef.current === mount && displayedJobRef.current === jobId;
    const current = () =>
      stillDisplayed() && reviewTokenRef.current === writeToken;
    let outcome: DecisionOutcome = "uncertain";
    let accepted: CutReview | null = null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), writeTimeoutMs());
    try {
      const response = await fetch(reviewUrl(topicId, revisionId, jobId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: controller.signal,
      });
      // A refusal or untrusted answer still describes the displayed cut even
      // when an input change has made its projection stale, so the outcome is
      // classified for that exact cut whenever it is still shown.
      if (stillDisplayed()) {
        if (response.status === 409) {
          outcome = "conflict";
        } else if (response.status === 400) {
          outcome = "invalid";
        } else if (response.status === 201) {
          try {
            const envelope: unknown = await response.json();
            if (stillDisplayed()) {
              const next = parseCutReview(envelope, topicId, revisionId, jobId);
              if (next !== null && matches(next)) {
                accepted = next;
                outcome = "ok";
              } else {
                outcome = "uncertain";
              }
            }
          } catch {
            // Leave the outcome uncertain: only a validated acknowledgement counts.
          }
        } else {
          outcome = "uncertain";
        }
      }
    } catch {
      // Leave the outcome uncertain: only a validated acknowledgement counts.
    } finally {
      clearTimeout(timer);
    }
    if (stillDisplayed()) {
      if (outcome === "ok" && accepted !== null) {
        // The acknowledgement is confirmed, but its projection only applies
        // while no newer read or invalidation superseded it.
        if (current()) {
          const next = accepted;
          reviewRef.current = next;
          reviewJobRef.current = jobId;
          setReview(next);
          setReviewJobId(jobId);
          setReviewError("");
        }
        setApproveJobId(null);
        updateFeedback(null);
      } else if (outcome === "conflict") {
        reviewLockRef.current = jobId;
        setReviewLockJobId(jobId);
        setReviewError(REVIEW_CONFLICT_MESSAGE);
        setApproveJobId(null);
      } else if (outcome === "invalid") {
        // An otherwise eligible position outside the caption timeline: keep
        // the feedback so the creator can recapture it, without locking the cut.
        setReviewError(REVIEW_POSITION_MESSAGE);
      } else {
        reviewLockRef.current = jobId;
        setReviewLockJobId(jobId);
        setReviewError(REVIEW_UNCERTAIN_MESSAGE);
        setApproveJobId(null);
      }
    }
    if (mountRef.current === mount && reviewWriteSeqRef.current === writeSeq) {
      reviewWritingRef.current = false;
      setReviewWriting(false);
      flushDeferredReview();
    }
  }

  function submitApproval() {
    const job = displayedJobRef.current;
    if (job === null || approveJobId !== job) return;
    if (!decisionsAllowed(job)) return;
    const decision: CutDecision = { status: "Approved" };
    void sendCutDecision(
      job,
      decision,
      (accepted) =>
        accepted.decision !== null && accepted.decision.status === "Approved",
    );
  }

  function submitFeedback() {
    const held = feedbackRef.current;
    const job = displayedJobRef.current;
    if (held === null || job === null || held.jobId !== job) return;
    if (!decisionsAllowed(job)) return;
    const note = held.note.trim();
    if (!validCutNote(note)) return;
    if (!positionInTimeline(held.positionMs)) {
      setReviewError(REVIEW_POSITION_MESSAGE);
      return;
    }
    const decision: CutDecision = {
      status: "Changes requested",
      positionMs: held.positionMs,
      note,
    };
    void sendCutDecision(
      job,
      decision,
      (accepted) =>
        accepted.decision !== null &&
        accepted.decision.status === "Changes requested" &&
        accepted.decision.note === note &&
        accepted.decision.positionMs === held.positionMs,
    );
  }

  type ExportOutcome = "ok" | "conflict" | "invalid" | "uncertain";

  /**
   * Fetch one artifact of the displayed approved cut. The response is checked
   * for its expected MIME essence, exact attachment filename for this job and
   * nonempty bytes before a Blob exists; a redirect, refusal or untrusted body
   * saves nothing and locks exports until an explicit manual refresh.
   */
  async function downloadCut(kind: CutExportKind) {
    const job = displayedJobRef.current;
    if (phase !== "ready" || view === null || job === null) return;
    if (unconfirmedRef.current || inputsVersionRef.current !== inputsVersion) {
      return;
    }
    if (exportingRef.current !== "") return;
    if (exportLockRef.current === job) return;
    if (!mediaLoaded || mediaJobId !== job) return;
    if (!reviewAllowsExport(reviewFor(job))) return;
    const mount = mountRef.current;
    const token = exportTokenRef.current + 1;
    exportTokenRef.current = token;
    exportingRef.current = kind;
    setExporting(kind);
    setExportError("");
    const release = () => {
      if (mountRef.current === mount && exportTokenRef.current === token) {
        exportingRef.current = "";
        setExporting("");
      }
    };
    const current = () =>
      mountRef.current === mount &&
      exportTokenRef.current === token &&
      displayedJobRef.current === job &&
      reviewJobRef.current === job &&
      reviewAllowsExport(reviewRef.current);
    let failed = false;
    let outcome: ExportOutcome = "ok";
    let filename: string | null = null;
    let blob: Blob | null = null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), writeTimeoutMs());
    try {
      const response = await fetch(exportUrl(topicId, revisionId, job, kind), {
        cache: "no-store",
        redirect: "manual",
        signal: controller.signal,
      });
      if (!current()) {
        release();
        return;
      }
      const expected = CUT_EXPORTS[kind];
      if (response.type === "opaqueredirect" || response.redirected) {
        failed = true;
        outcome = "invalid";
      } else if (response.status === 409) {
        failed = true;
        outcome = "conflict";
      } else if (response.status !== 200) {
        failed = true;
        outcome = "uncertain";
      } else {
        const essence = mediaEssence(response.headers.get("content-type"));
        const headerName = attachmentFilename(
          response.headers.get("content-disposition"),
        );
        if (
          essence !== expected.mime ||
          headerName !== `veyra-${job}.${expected.extension}`
        ) {
          failed = true;
          outcome = "invalid";
        } else {
          const bytes = await response.arrayBuffer();
          if (!current()) {
            release();
            return;
          }
          if (bytes.byteLength === 0) {
            failed = true;
            outcome = "invalid";
          } else {
            filename = headerName;
            blob = new Blob([bytes], { type: expected.mime });
          }
        }
      }
    } catch {
      if (!current()) {
        release();
        return;
      }
      failed = true;
      outcome = "uncertain";
    } finally {
      clearTimeout(timer);
    }
    if (!current()) {
      release();
      return;
    }
    if (!failed && filename !== null && blob !== null) {
      let url: string | null = null;
      try {
        url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        anchor.click();
      } catch {
        failed = true;
        outcome = "uncertain";
      } finally {
        if (url !== null) URL.revokeObjectURL(url);
      }
    }
    release();
    if (failed) {
      exportLockRef.current = job;
      setExportLockJobId(job);
      setExportError(
        outcome === "conflict"
          ? EXPORT_CONFLICT_MESSAGE
          : outcome === "invalid"
            ? EXPORT_INVALID_MESSAGE
            : EXPORT_UNCERTAIN_MESSAGE,
      );
    }
  }

  const busy = pending !== "";
  // The rendered props may lead the effect that invalidates an old review by
  // one render: until the current inputs are confirmed, nothing is actionable.
  const inputsSettled = inputsVersionRef.current === inputsVersion;
  const snapshotConfirmed = !unconfirmed && inputsSettled;
  const selectedSoundtrack =
    phase === "ready" && view !== null ? chosenSoundtrack(mode, view) : null;
  const canQueue =
    phase === "ready" &&
    view !== null &&
    pending === "" &&
    uncertain === null &&
    snapshotConfirmed &&
    visualsAdmitted(storyboard.style, view) &&
    selectedSoundtrack !== null;
  const missingVisuals =
    view === null
      ? []
      : BEATS.map((_beat, index) => index).filter(
          (index) => view.visuals[index] === null,
        );
  const missingFootage =
    view === null
      ? []
      : BEATS.map((_beat, index) => index).filter(
          (index) =>
            view.visuals[index] === null ||
            view.visualMimes[index] !== "video/mp4",
        );
  const missingNarration =
    view === null
      ? []
      : BEATS.map((_beat, index) => index).filter(
          (index) => view.selected[index] === null,
        );
  const statusOutdated =
    unconfirmed ||
    (view !== null && view.latest !== null && outdated(view.latest, view));
  const readyOutdated =
    unconfirmed ||
    (view !== null && view.lastReady !== null && outdated(view.lastReady, view));
  const displayedJob = view?.lastReady?.id ?? null;
  const visibleReview =
    review !== null && reviewJobId === displayedJob ? review : null;
  const reviewLocked =
    displayedJob !== null && reviewLockJobId === displayedJob;
  const mediaReady =
    displayedJob !== null && mediaLoaded && mediaJobId === displayedJob;
  const canDecideCut =
    phase === "ready" &&
    view !== null &&
    snapshotConfirmed &&
    visibleReview !== null &&
    visibleReview.blockedBy === null &&
    visibleReview.decision === null &&
    visibleReview.canDecide &&
    !reviewLocked &&
    !reviewWriting &&
    !busy &&
    mediaReady;
  // The cut launch is offered only for the displayed ready cut's current,
  // matching, actionable and undecided review. A changed target or a pending
  // review read clears it without waiting for any older answer.
  const cutLaunchTarget: ReviewLaunchTarget | null =
    phase === "ready" &&
    displayedJob !== null &&
    visibleReview !== null &&
    visibleReview.blockedBy === null &&
    visibleReview.decision === null &&
    visibleReview.canDecide &&
    snapshotConfirmed &&
    !reviewLocked &&
    !reviewWriting &&
    !busy
      ? {
          kind: "Video",
          topicId,
          revisionId,
          revisionNumber,
          jobId: displayedJob,
        }
      : null;
  const visibleFeedback =
    feedback !== null && displayedJob !== null && feedback.jobId === displayedJob
      ? feedback
      : null;
  const canSubmitFeedback =
    visibleFeedback !== null &&
    canDecideCut &&
    validCutNote(visibleFeedback.note.trim()) &&
    positionInTimeline(visibleFeedback.positionMs);
  const approvalOpen =
    approveJobId !== null &&
    displayedJob !== null &&
    approveJobId === displayedJob &&
    snapshotConfirmed &&
    visibleReview !== null &&
    visibleReview.blockedBy === null &&
    visibleReview.decision === null &&
    !reviewLocked &&
    mediaReady;
  const reviewState =
    visibleReview !== null
      ? "ready"
      : reviewError !== "" || !snapshotConfirmed
        ? "failed"
        : "loading";
  const savedDecision = visibleReview?.decision ?? null;
  const exportLocked =
    displayedJob !== null && exportLockJobId === displayedJob;
  const canExportCut =
    phase === "ready" &&
    view !== null &&
    snapshotConfirmed &&
    displayedJob !== null &&
    visibleReview !== null &&
    reviewAllowsExport(visibleReview) &&
    !exportLocked &&
    exporting === "" &&
    !reviewWriting &&
    !busy &&
    mediaReady;

  useToolEntry(autoOpen, open);

  return (
    <section
      className="video-preview"
      data-role="video-preview"
      data-topic-id={topicId}
      data-revision-id={revisionId}
      aria-label="Video preview"
    >
      <h5>Preview</h5>
      {phase === "closed" && (
        <button
          type="button"
          className="secondary"
          data-role="video-preview-open"
          onClick={() => void open()}
          disabled={busy}
        >
          Open preview
        </button>
      )}
      {phase === "loading" && (
        <p className="info" role="status" data-role="video-preview-pending">
          Loading preview…
        </p>
      )}
      {phase === "unknown" && (
        <div className="alert panel" role="alert" data-role="video-preview-unknown">
          <p>{problem === "" ? UNAVAILABLE_MESSAGE : problem}</p>
          <button
            type="button"
            className="secondary"
            data-role="video-preview-refresh"
            onClick={() => void refreshPreview()}
            disabled={busy}
          >
            Refresh preview
          </button>
        </div>
      )}
      {phase === "ready" && view !== null && (
        <>
          {pending === "load" && (
            <p className="info" role="status" data-role="video-preview-pending">
              Refreshing preview…
            </p>
          )}
          {pending === "queue" && (
            <p className="info" role="status" data-role="video-preview-pending">
              Queueing preview…
            </p>
          )}
          {problem !== "" && (
            <div
              className="alert panel"
              role="alert"
              data-role="video-preview-problem"
            >
              <p>{problem}</p>
            </div>
          )}

          <div className="video-preview-controls">
            <div className="field">
              <label htmlFor="video-preview-soundtrack">Soundtrack</label>
              <select
                id="video-preview-soundtrack"
                data-role="video-preview-soundtrack"
                value={mode}
                disabled={busy}
                onChange={(event) => setMode(event.target.value as Mode)}
              >
                <option value="">Choose a soundtrack</option>
                <option value="silent">Silent</option>
                <option value="wav">Supplied WAV audio</option>
                <option value="narration">Narration takes</option>
              </select>
            </div>

            {mode === "wav" && view.audioId !== null && revisionNumber > 1 && (
              <p className="info">Check that the assigned WAV still matches this revision’s words and timing.</p>
            )}
            {mode === "wav" && view.audioId === null && (
              <div
                className="alert panel"
                role="alert"
                data-role="video-preview-audio-missing"
              >
                <p>{AUDIO_MISSING_MESSAGE}</p>
              </div>
            )}

            {mode === "narration" && missingNarration.length > 0 && (
              <div
                className="alert panel"
                role="alert"
                data-role="video-preview-narration-missing"
              >
                <p>Narration is incomplete. Select a take for each missing beat:</p>
                <ul>
                  {missingNarration.map((index) => (
                    <li
                      key={BEATS[index]}
                      data-role="video-preview-missing-beat"
                      data-beat={BEATS[index]}
                    >
                      {BEATS[index]}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {storyboard.style === "Color" && missingVisuals.length > 0 && (
              <div
                className="alert panel"
                role="alert"
                data-role="video-preview-visuals-missing"
              >
                <p>
                  Color needs a visual in every beat:{" "}
                  {missingVisuals.map((index) => BEATS[index]).join(", ")}
                </p>
              </div>
            )}

            {storyboard.style === "Documentary" && missingFootage.length > 0 && (
              <div
                className="alert panel"
                role="alert"
                data-role="video-preview-footage"
              >
                <p>
                  Documentary needs real footage in every beat:{" "}
                  {missingFootage.map((index) => BEATS[index]).join(", ")}
                </p>
                <button
                  type="button"
                  className="secondary"
                  data-role="video-preview-simple"
                  disabled={busy}
                  onClick={() => onChangeStyle?.("Simple")}
                >
                  Change treatment to Simple
                </button>
              </div>
            )}
          </div>

          <div className="outputs-actions">
            <button
              type="button"
              className="primary"
              data-role="video-preview-queue"
              disabled={!canQueue}
              onClick={() => queuePreview()}
            >
              Queue preview
            </button>
            <button
              type="button"
              className="secondary"
              data-role="video-preview-refresh"
              disabled={busy || reviewWriting}
              onClick={() => void refreshPreview()}
            >
              Refresh preview
            </button>
            {uncertain !== null && (
              <button
                type="button"
                className="primary"
                data-role="video-preview-replay"
                disabled={busy}
                onClick={() => replayUncertain()}
              >
                Retry request
              </button>
            )}
            {uncertain === null && view.latest?.state === "failed" && (
              <button
                type="button"
                className="secondary"
                data-role="video-preview-retry"
                disabled={!canQueue}
                onClick={() => queuePreview()}
              >
                Retry preview
              </button>
            )}
          </div>

          {view.latest === null ? (
            <p className="info" data-role="video-preview-empty">
              No preview job yet.
            </p>
          ) : (
            <div
              className="info"
              role="status"
              data-role="video-preview-status"
              data-state={view.latest.state}
              data-job-id={view.latest.id}
              data-outdated={statusOutdated ? "true" : "false"}
              data-unconfirmed={unconfirmed ? "true" : "false"}
            >
              <p>
                Preview{" "}
                <span data-part="preview-state">
                  {STATE_LABELS[view.latest.state]}
                </span>
                {view.latest.state === "failed" && (
                  <>
                    {" "}
                    ·{" "}
                    <span
                      data-part="preview-error"
                      data-role="video-preview-error"
                    >
                      {view.latest.error}
                    </span>
                  </>
                )}
              </p>
            </div>
          )}

          {view.lastReady !== null && (
            <div
              className="video-preview-result"
              data-role="video-preview-result"
              data-job-id={view.lastReady.id}
              data-outdated={readyOutdated ? "true" : "false"}
              data-unconfirmed={unconfirmed ? "true" : "false"}
            >
              <h6>Playable preview</h6>
              <video
                ref={videoRef}
                className="video-preview-player"
                data-role="video-preview-player"
                controls
                preload="metadata"
                playsInline
                aria-label={`Private preview video ${view.lastReady.id}`}
                src={artifactUrl(
                  previewUrl(topicId, revisionId),
                  view.lastReady.id,
                  "video",
                )}
                onLoadedMetadata={noteMediaReady}
                onDurationChange={noteMediaReady}
                onCanPlay={noteMediaReady}
                onEmptied={resetMedia}
                onError={() => {
                  const video = videoRef.current;
                  if (video === null || video.readyState < 1) resetMedia();
                }}
              >
                <track
                  data-role="video-preview-captions"
                  kind="captions"
                  key={view.lastReady.id}
                  ref={(element) => {
                    if (!element) return;
                    const sync = () => {
                      const track = element.track;
                      if (track.cues?.[0]?.id === "veyra-burned-1") track.mode = "hidden";
                    };
                    element.addEventListener("load", sync);
                    sync();
                    return () => element.removeEventListener("load", sync);
                  }}
                  default
                  srcLang="en"
                  label="Captions"
                  src={artifactUrl(
                    previewUrl(topicId, revisionId),
                    view.lastReady.id,
                    "captions",
                  )}
                />
              </video>
              {readyOutdated && (
                <p className="info" data-role="video-preview-outdated">
                  {unconfirmed
                    ? "Unconfirmed: the saved inputs changed and the current snapshot could not be loaded, so this preview may be outdated."
                    : "Outdated: the confirmed inputs changed since this preview was rendered."}
                </p>
              )}

              <section
                className="video-preview-review"
                data-role="video-preview-review"
                data-job-id={view.lastReady.id}
                data-revision-number={revisionNumber}
                data-state={reviewState}
                data-decision={savedDecision?.status ?? ""}
                data-can-decide={visibleReview ? String(visibleReview.canDecide) : "false"}
                data-can-export={visibleReview ? String(visibleReview.canExport) : "false"}
                data-blocked-by={visibleReview?.blockedBy ?? ""}
                aria-label="Cut review"
              >
                <h6>Cut review</h6>
                <p className="info" data-part="review-summary">
                  <span data-part="review-revision">Revision r{revisionNumber}</span>{" "}
                  · <span data-part="review-cut">Cut {view.lastReady.id}</span> ·{" "}
                  <span data-part="review-soundtrack">
                    Soundtrack {soundtrackLabel(view.lastReady.soundtrack)}
                  </span>
                </p>
                <p className="info">
                  <span data-part="review-script-status">
                    Script: {scriptStatus}
                  </span>{" "}
                  ·{" "}
                  <span data-part="review-cut-status">
                    Cut: {cutStatusLabel(visibleReview, reviewError !== "" || !snapshotConfirmed)}
                  </span>
                </p>
                {reviewState === "loading" && (
                  <p
                    className="info"
                    role="status"
                    data-role="video-preview-review-pending"
                  >
                    Checking the cut review…
                  </p>
                )}
                {reviewError !== "" && (
                  <div
                    className="alert panel"
                    role="alert"
                    data-role="video-preview-review-error"
                  >
                    <p>{reviewError}</p>
                  </div>
                )}
                {visibleReview !== null && visibleReview.blockedBy !== null && (
                  <div
                    className="alert panel"
                    role="alert"
                    data-role="video-preview-blocked"
                    data-blocker={visibleReview.blockedBy}
                  >
                    <p>{BLOCKED_MESSAGES[visibleReview.blockedBy]}</p>
                  </div>
                )}

                <ReviewLaunch target={cutLaunchTarget} />

                <div className="outputs-actions" data-role="video-preview-actions">
                  <button
                    type="button"
                    className="primary"
                    data-role="video-preview-approve"
                    disabled={!canDecideCut || approvalOpen}
                    onClick={() => openApproval()}
                  >
                    {APPROVAL_CONFIRM_LABEL}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    data-role="video-preview-feedback-open"
                    disabled={
                      !canDecideCut || approvalOpen || visibleFeedback !== null
                    }
                    onClick={() => openFeedback()}
                  >
                    Request changes
                  </button>
                </div>

                <div
                  className="outputs-actions"
                  data-role="video-preview-exports"
                  data-job-id={view.lastReady.id}
                >
                  {canExportCut && <p className="info">Next, download the approved MP4 and captions. Your files remain private.</p>}
                  <button
                    type="button"
                    className="primary"
                    data-role="video-preview-download-video"
                    data-job-id={view.lastReady.id}
                    disabled={!canExportCut}
                    onClick={() => void downloadCut("video")}
                  >
                    Download MP4
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    data-role="video-preview-download-captions"
                    data-job-id={view.lastReady.id}
                    disabled={!canExportCut}
                    onClick={() => void downloadCut("captions")}
                  >
                    Download captions
                  </button>
                </div>
                {exportError !== "" && (
                  <div
                    className="alert panel"
                    role="alert"
                    data-role="video-preview-export-error"
                  >
                    <p>{exportError}</p>
                  </div>
                )}

                {approvalOpen && (
                  <div
                    className="alert panel"
                    data-role="video-preview-approve-confirm"
                  >
                    <p>
                      Approve cut {displayedJob} on revision r{revisionNumber}?
                      This approves only this displayed cut and never the saved
                      script or Post decision.
                    </p>
                    <div className="outputs-actions">
                      <button
                        type="button"
                        className="primary"
                        data-role="video-preview-approve-submit"
                        disabled={!canDecideCut}
                        onClick={() => submitApproval()}
                      >
                        {APPROVAL_CONFIRM_LABEL}
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        data-role="video-preview-approve-cancel"
                        disabled={reviewWriting}
                        onClick={() => cancelApproval()}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {visibleReview !== null &&
                  savedDecision !== null &&
                  savedDecision.status === "Approved" && (
                    <p
                      className="info"
                      data-role="video-preview-decision"
                      data-decision="Approved"
                    >
                      This cut is approved.
                    </p>
                  )}

                {visibleReview !== null &&
                  savedDecision !== null &&
                  savedDecision.status === "Changes requested" && (
                    <div
                      className="video-preview-saved-feedback"
                      data-role="video-preview-saved-feedback"
                      data-position-ms={savedDecision.positionMs}
                    >
                      <p className="info">
                        Changes requested at{" "}
                        <span data-part="saved-position">
                          {formatCutTime(savedDecision.positionMs)}
                        </span>
                      </p>
                      <p className="outputs-note" data-part="saved-feedback-note">
                        {savedDecision.note}
                      </p>
                      <button
                        type="button"
                        className="secondary"
                        data-role="video-preview-feedback-seek"
                        disabled={!mediaReady || reviewWriting}
                        onClick={() =>
                          seekSavedFeedback(savedDecision.positionMs)
                        }
                      >
                        Seek to feedback
                      </button>
                    </div>
                  )}

                {visibleFeedback !== null && !approvalOpen && (
                  <div
                    className="video-preview-feedback"
                    data-role="video-preview-feedback"
                    data-job-id={visibleFeedback.jobId}
                    data-position-ms={visibleFeedback.positionMs}
                    data-revision-number={visibleFeedback.revisionNumber}
                  >
                    <p className="info">
                      Paused at{" "}
                      <span data-part="feedback-position">
                        {formatCutTime(visibleFeedback.positionMs)}
                      </span>{" "}
                      for cut {visibleFeedback.jobId} · revision r
                      {visibleFeedback.revisionNumber} · review cut status:{" "}
                      <span data-part="feedback-cut-status">
                        {cutStatusLabel(visibleFeedback.review, false)}
                      </span>
                    </p>
                    <div className="field">
                      <label htmlFor="video-preview-feedback-note">
                        Feedback note
                      </label>
                      <textarea
                        id="video-preview-feedback-note"
                        data-role="video-preview-feedback-note"
                        rows={3}
                        value={visibleFeedback.note}
                        disabled={reviewWriting}
                        onChange={(event) =>
                          editFeedbackNote(event.target.value)
                        }
                      />
                    </div>
                    <div className="outputs-actions">
                      <button
                        type="button"
                        className="secondary"
                        data-role="video-preview-feedback-recapture"
                        disabled={!mediaReady || reviewWriting}
                        onClick={() => recaptureFeedback()}
                      >
                        Use current position
                      </button>
                      <button
                        type="button"
                        className="primary"
                        data-role="video-preview-feedback-submit"
                        disabled={!canSubmitFeedback}
                        onClick={() => submitFeedback()}
                      >
                        Send feedback
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        data-role="video-preview-feedback-cancel"
                        disabled={reviewWriting}
                        onClick={() => cancelFeedback()}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}
        </>
      )}
    </section>
  );
}
