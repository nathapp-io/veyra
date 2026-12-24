"use client";

import { useEffect, useRef, useState } from "react";
import type {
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

/**
 * Private previews of one saved Video revision. The panel is mounted beside
 * the saved storyboard, loads only when the creator opens it, reads one
 * unified server snapshot of the confirmed inputs and the latest outcome,
 * queues only an explicit soundtrack from that snapshot and plays the newest
 * ready job. An ambiguous write is never resent on its own: only an explicit
 * replay of its identical body resolves it, while a confirmed failure needs a
 * new request ID.
 */
export function VideoPreview({
  topicId,
  revisionId,
  storyboard,
  inputsVersion = 0,
  onChangeStyle,
}: {
  topicId: string;
  revisionId: string;
  /** The saved board whose style decides which visual slots are admissible. */
  storyboard: Storyboard;
  /** Increments after a confirmed sibling media or narration input change. */
  inputsVersion?: number;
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
  const reloadRequestedRef = useRef(false);
  const unconfirmedRef = useRef(unconfirmed);
  viewRef.current = view;
  uncertainRef.current = uncertain;
  phaseRef.current = phase;
  unconfirmedRef.current = unconfirmed;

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
    setPhase("closed");
    setView(null);
    setMode("");
    setPending("");
    setProblem("");
    setUncertain(null);
    setUnconfirmed(false);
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

  /** Adopt one confirmed snapshot. A read never resolves an uncertain write. */
  function applyView(next: PreviewView) {
    viewRef.current = next;
    unconfirmedRef.current = false;
    setView(next);
    setUnconfirmed(false);
    setPhase("ready");
  }

  /** Reload the snapshot after a sibling confirmed a changed input. */
  async function reloadForInputs() {
    const mount = mountRef.current;
    const op = beginBusy("load");
    try {
      const result = await loadView();
      if (mountRef.current !== mount) return;
      if (result.kind === "view") {
        applyView(result.view);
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
    // Every read started before this confirmed input change is stale.
    requestRef.current += 1;
    if (phaseRef.current === "closed") return;
    if (busyRef.current === "queue") {
      reloadRequestedRef.current = true;
      return;
    }
    reloadRequestedRef.current = false;
    void reloadForInputs();
    // The version prop is the signal; refs hold the latest state.
  }, [inputsVersion]);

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
        applyView(result.view);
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
    if (busyRef.current !== "" || phase === "closed" || phase === "loading") {
      return;
    }
    const mount = mountRef.current;
    const op = beginBusy("load");
    try {
      const result = await loadView();
      if (mountRef.current !== mount) return;
      if (result.kind === "view") {
        applyView(result.view);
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
        setView((prev) =>
          prev === null
            ? prev
            : {
                ...prev,
                latest: accepted,
                lastReady:
                  accepted.state === "ready" ? accepted : prev.lastReady,
              },
        );
        setProblem("");
        return;
      }
      if (outcome === "refused") {
        uncertainRef.current = null;
        setUncertain(null);
        const result = await loadView();
        if (!current()) return;
        if (result.kind === "view") applyView(result.view);
        setProblem(CONFLICT_MESSAGE);
        return;
      }
      // The job may or may not exist: read the latest outcome for the creator,
      // but never resend the body on our own.
      uncertainRef.current = body;
      setUncertain(body);
      const result = await loadView();
      if (!current()) return;
      if (result.kind === "view") applyView(result.view);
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

  const busy = pending !== "";
  const selectedSoundtrack =
    phase === "ready" && view !== null ? chosenSoundtrack(mode, view) : null;
  const canQueue =
    phase === "ready" &&
    view !== null &&
    pending === "" &&
    uncertain === null &&
    !unconfirmed &&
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
              disabled={busy}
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
              >
                <track
                  data-role="video-preview-captions"
                  kind="captions"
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
            </div>
          )}
        </>
      )}
    </section>
  );
}
