import { MotionReview } from "./motion-review";
import { MotionPlanner } from "./motion-plan";
import { useEffect, useRef, useState } from "react";
import type {
  PreviewBoardScene,
  MediaAsset,
  MediaView,
  MotionBeat,
  MotionChoice,
  MotionJob,
  MotionProvenance,
  MotionState,
  MotionView,
  MotionWorkflow,
  QueueMotion,
  Style,
} from "@veyra/contracts";
import {
  VISUAL_BEATS,
  profiles,
  isProfile,
  generatedOf,
  isCanonicalUuid,
  isMotionBeat,
  isRecord,
  sameKeys,
  validMediaView,
} from "./media-view";

/** Default model for new jobs. */
const WORKFLOW: MotionWorkflow = "wan22-i2v-v1";
/** The largest seed the worker's 32-bit generator accepts. */
const MAX_SEED = 2147483647;
/** The longest direction one job may store, in code points after trimming. */
const MAX_DIRECTION = 500;
const DEFAULT_SEED = "42";

const STATE_LABELS: Record<MotionState, string> = {
  queued: "Queued",
  running: "Running",
  interrupted: "Interrupted",
  failed: "Failed",
  ready: "Ready",
};
const STATE_NAMES: readonly MotionState[] = [
  "queued",
  "running",
  "interrupted",
  "failed",
  "ready",
];
const JOB_KEYS = [
  "id",
  "revisionId",
  "beat",
  "sourceAssetId",
  "direction",
  "seed",
  "workflow",
  "state",
  "assetId",
];

const DESTINATION = "the operator's configured ComfyUI instance";
const CONSENT_LABEL =
  "I have permission to animate this image and send it to the operator's configured ComfyUI instance";
const RETENTION_NOTICE =
  "The operator's ComfyUI instance may be privately forwarded, and it may retain the uploaded image, its generation history and the output files. Veyra does not delete them.";
const GENERATED_LABEL = "Generated motion";
const ARTIFACT_WARNING =
  "Generated motion. Check the result for deformation and misleading action before you use this clip. A finished render never changes a beat on its own.";
const INTERRUPTED_WARNING =
  "The attempt timed out. ComfyUI might still be running it; Veyra will not send it again on its own.";
const UNAVAILABLE_MESSAGE =
  "Motion is unavailable. Refresh to check what is saved; nothing is queued again automatically.";
const REFRESH_MESSAGE =
  "Motion could not be refreshed. The confirmed attempts are still shown.";
const QUEUE_CONFLICT_MESSAGE =
  "The request was refused: the saved board, brief or this beat's still already changed. Refresh before trying again.";
const QUEUE_AMBIGUOUS_MESSAGE =
  "The request could not be confirmed. Nothing is sent again automatically; replay the retained request to reconcile it.";
const CHOICE_CONFLICT_MESSAGE =
  "That choice was refused: the saved slot or the clip already changed. Both views were reloaded; nothing was repeated.";
const CHOICE_AMBIGUOUS_MESSAGE =
  "The choice could not be confirmed. Both views were reloaded; nothing is sent again automatically.";
const CHOICE_STALE_MESSAGE =
  "The saved media changed while the choice was pending. Both views were reloaded; nothing was replaced.";
const CHOICE_UNRESOLVED_MESSAGE =
  "The choice could not be confirmed and both saved views could not be reloaded. Refresh to check what is saved; nothing is sent again automatically.";
const LIVE_BLOCKED_MESSAGE = "This beat already has a request in flight.";
const RECOVERY_MESSAGE =
  "The saved motion view could not be read, so the retained request is still unresolved.";

type Phase = "loading" | "ready" | "unknown";
type Pending = "" | "load" | "queue" | "choice" | "reconcile";

/**
 * Shared coordination between the media library and its motion panel. Every
 * confirmed replacement of the displayed saved view advances one generation,
 * so either panel can tell whether the state it acted on is still displayed.
 * A choice takes the one mutation guard so an ordinary assignment cannot run
 * while its write is pending.
 */
export interface MediaGuard {
  /** The saved view the library last confirmed, or null while unknown. */
  view(): MediaView | null;
  /** Advances whenever a confirmed saved view replaces the displayed one. */
  generation(): number;
  /** True while an ordinary media mutation or refresh is in flight. */
  mediaBusy(): boolean;
  /** Hold the shared mutation guard for one choice; false when media holds it. */
  beginChoice(): boolean;
  /** Release the shared mutation guard held by a choice. */
  endChoice(): void;
}

function wellFormedUnicode(value: string): boolean {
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

/** The exact trimmed direction one job may store, or null when it may not. */
function directionValue(raw: string): string | null {
  if (raw.includes("\0") || !wellFormedUnicode(raw)) return null;
  const trimmed = raw.trim();
  const length = Array.from(trimmed).length;
  return length >= 1 && length <= MAX_DIRECTION ? trimmed : null;
}

/** One whole seed in the worker's range, or null for anything else. */
function seedValue(raw: string): number | null {
  if (!/^\d{1,10}$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 && value <= MAX_SEED ? value : null;
}

function isMotionState(value: unknown): value is MotionState {
  return (
    typeof value === "string" && (STATE_NAMES as readonly string[]).includes(value)
  );
}

/** One public motion attempt of exactly the requested saved revision. */
function validJob(value: unknown, revisionId: string): value is MotionJob {
  return (
    isRecord(value) &&
    sameKeys(value, JOB_KEYS) &&
    isCanonicalUuid(value.id) &&
    value.revisionId === revisionId &&
    isMotionBeat(value.beat) &&
    isCanonicalUuid(value.sourceAssetId) &&
    typeof value.direction === "string" &&
    directionValue(value.direction) !== null &&
    typeof value.seed === "number" &&
    Number.isInteger(value.seed) &&
    value.seed >= 0 &&
    value.seed <= MAX_SEED &&
    isProfile(value.workflow) &&
    isMotionState(value.state) &&
    (value.assetId === null || isCanonicalUuid(value.assetId))
  );
}

/** A complete motion view of one saved revision and nothing else. */
function validMotionView(value: unknown, revisionId: string): value is MotionView {
  if (!isRecord(value) || !sameKeys(value, ["revisionId", "jobs"])) return false;
  if (value.revisionId !== revisionId) return false;
  if (!Array.isArray(value.jobs)) return false;
  const jobs = value.jobs as unknown[];
  if (!jobs.every((job) => validJob(job, revisionId))) return false;
  const ids = jobs.map((job) => (job as MotionJob).id);
  return new Set(ids).size === ids.length;
}

/** True only when the reply describes exactly the request it answers. */
function sameRequest(job: MotionJob, request: QueueMotion): boolean {
  return (
    job.beat === request.beat &&
    job.sourceAssetId === request.sourceAssetId &&
    job.direction === request.direction &&
    job.seed === request.seed &&
    job.workflow === request.workflow
  );
}

/** Parse a response as exactly `{ret: 0, data}` at the expected status. */
async function readEnvelope(
  response: Response,
  status: number,
): Promise<unknown> {
  if (response.status !== status) throw Error("Unexpected status");
  const body: unknown = await response.json();
  if (!isRecord(body) || !sameKeys(body, ["ret", "data"]) || body.ret !== 0) {
    throw Error("Invalid envelope");
  }
  return body.data;
}

/** One fresh canonical lowercase UUID, the request identity of one attempt. */
function randomUuid(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The imported still one beat holds, or null for a clip, footage or nothing. */
function stillOf(view: MediaView, beat: MotionBeat): MediaAsset | null {
  const id = view.slots[beat];
  if (typeof id !== "string") return null;
  const asset = view.assets.find((item) => item.id === id);
  if (asset === undefined) return null;
  if (generatedOf(asset) !== null) return null;
  return asset.mime === "image/png" || asset.mime === "image/jpeg" ? asset : null;
}

/** The generated clip one beat holds, or null when it holds anything else. */
function clipOf(view: MediaView, beat: MotionBeat): MediaAsset | null {
  const id = view.slots[beat];
  if (typeof id !== "string") return null;
  const asset = view.assets.find((item) => item.id === id);
  if (asset === undefined) return null;
  return generatedOf(asset) === null ? null : asset;
}

/** The visual beats this saved board may animate or compare. */
function motionBeats(view: MediaView): MotionBeat[] {
  return VISUAL_BEATS.filter(
    (name) => stillOf(view, name) !== null || clipOf(view, name) !== null,
  );
}

/**
 * A choice reply is adopted only when it names this revision and shows the
 * exact result the action promised: a generated clip of the job now assigned
 * to its beat, or the frozen still back in the beat the clip just held.
 */
function confirmsChoice(
  next: MediaView,
  action: MotionChoice["action"],
  job: MotionJob,
  expectedAssetId: string,
): boolean {
  if (next.revisionId !== job.revisionId) return false;
  const slot = next.slots[job.beat] ?? null;
  if (slot === null) return false;
  if (action === "restore") {
    if (slot !== job.sourceAssetId) return false;
    const restored = next.assets.find((asset) => asset.id === expectedAssetId);
    return (
      restored !== undefined &&
      generatedOf(restored)?.jobId === job.id &&
      generatedOf(restored)?.beat === job.beat
    );
  }
  if (expectedAssetId !== job.sourceAssetId) return false;
  const assigned = next.assets.find((asset) => asset.id === slot);
  if (assigned === undefined) return false;
  const provenance: MotionProvenance | null = generatedOf(assigned);
  return (
    provenance !== null &&
    provenance.jobId === job.id &&
    provenance.revisionId === job.revisionId &&
    provenance.beat === job.beat &&
    provenance.sourceAssetId === job.sourceAssetId &&
    provenance.workflow === job.workflow
  );
}

/**
 * Private motion attempts of one saved Video revision, mounted beside its
 * confirmed media assignments. One deliberate request covers one confirmed
 * still of an active, unflagged Color or Simple board; the panel shows the
 * source, beat, direction, seed, workflow, destination and retention warning
 * before any permission is given, and never queues on its own. A ready clip is
 * compared with its still — looping, muted and labeled as generated — and a
 * choice is adopted only from the server's own returned view.
 */
export function Motion({
  topicId,
  revisionId,
  view,
  style,
  scenes,
  needsReview,
  active,
  refreshKey = 0,
  guard,
  mediaPending,
  onAdoptView,
  onLeaveWarning,
  onReloadView,
}: {
  topicId: string;
  revisionId: string;
  /** The confirmed saved media view of this revision. */
  view: MediaView;
  /** The saved board's treatment: only Color and Simple animate a still. */
  style: Style;
  scenes: PreviewBoardScene[];
  /** Whether the brief behind this saved revision is flagged for review. */
  needsReview: boolean;
  /** Whether the topic is in the active collection. */
  active: boolean;
  /** Bumped whenever the saved media view is refreshed manually. */
  refreshKey?: number;
  /** Shared view generation and mutation guard of the media library. */
  guard: MediaGuard;
  /** True while an ordinary media mutation or refresh is in flight. */
  mediaPending: boolean;
  onLeaveWarning?: (message: string) => void;
  /**
   * Adopt a MediaView a confirmed choice returned, only while the displayed
   * view is still the generation the choice was based on.
   */
  onAdoptView: (next: MediaView, baseline: number) => boolean;
  /** Re-read the saved media view of this revision. */
  onReloadView: () => Promise<boolean>;
}) {
  const [phase, setPhase] = useState<Phase>("loading");
  const [jobs, setJobs] = useState<MotionJob[]>([]);
  const [pending, setPending] = useState<Pending>("");
  const [problem, setProblem] = useState("");
  const [beat, setBeat] = useState<MotionBeat | null>(null);
  const [workflow, selectWorkflow] = useState<MotionWorkflow>(WORKFLOW);
  const [draftDirection, setDirection] = useState("");
  const [suggestedFor, setSuggestedFor] = useState("");
  const [seedText, setSeedText] = useState(DEFAULT_SEED);
  // A permission is granted for one concrete source of this panel; every
  // change of the beat or of its still, including a detour through an
  // unassigned or generated slot, starts a new consent epoch, so returning to
  // an earlier source can never restore a stale checked state.
  const [consentStamp, setConsentStamp] = useState("");
  const consentKeyRef = useRef("");
  const consentEpochRef = useRef(0);
  // An explicit candidate a creator picked among ready attempts, by job id.
  const [chosenJobId, setChosenJobId] = useState("");
  // A choice whose outcome could not be reconciled by reading both views is
  // unresolved until a refresh-only recovery validates them both.
  const [unresolved, setUnresolved] = useState(false);
  // Every queue request whose outcome is still unknown, kept exactly as it
  // was sent so an explicit replay can reconcile it by its own ID.
  const [waiting, setWaiting] = useState<QueueMotion[]>([]);

  // Synchronous guards: a second activation before React commits sends
  // nothing, and a reply from a superseded mount, read or write is dropped.
  const mountRef = useRef(0);
  const busyRef = useRef(false);
  const loadRef = useRef(0);
  const writeRef = useRef(0);
  const viewRef = useRef(view);
  const phaseRef = useRef(phase);
  const mediaPendingRef = useRef(mediaPending);
  viewRef.current = view;
  phaseRef.current = phase;
  mediaPendingRef.current = mediaPending;

  const motionUrl = `/api/topics/${encodeURIComponent(topicId)}/outputs/Video/revisions/${encodeURIComponent(revisionId)}/motion`;
  const identity = `${topicId}:${revisionId}`;

  const beatOptions = motionBeats(view);
  const activeBeat: MotionBeat | null =
    beat !== null && beatOptions.includes(beat) ? beat : (beatOptions[0] ?? null);
  const source = activeBeat === null ? null : stillOf(view, activeBeat);
  const assignedClip = activeBeat === null ? null : clipOf(view, activeBeat);
  const offered =
    active &&
    !needsReview &&
    (style === "Color" || style === "Simple") &&
    activeBeat !== null;

  // Permission to animate one image is never permission for another one: the
  // key names the panel, beat and still it was given for, and every change of
  // that key advances an epoch. A permission stamped for an earlier epoch is
  // never restored when a beat or its still returns.
  const sourceKey =
    activeBeat === null || source === null ? "" : `${activeBeat}:${source.id}`;
  const consentKey = `${identity}:${activeBeat ?? ""}:${source?.id ?? ""}`;
  if (consentKeyRef.current !== consentKey) {
    consentKeyRef.current = consentKey;
    consentEpochRef.current += 1;
  }
  const consentStampNow = `${consentEpochRef.current}:${sourceKey}`;
  // Manual directions can be reused. Planner suggestions belong to one still.
  const direction = !suggestedFor || suggestedFor === consentStampNow ? draftDirection : "";
  const consent = sourceKey !== "" && consentStamp === consentStampNow;
  function setConsent(given: boolean) {
    setConsentStamp(given ? consentStampNow : "");
  }

  useEffect(() => {
    // Another saved revision is another panel: the previous view, draft and
    // in-flight answers belong to it and are dropped here.
    mountRef.current += 1;
    busyRef.current = false;
    loadRef.current += 1;
    writeRef.current += 1;
    guard.endChoice();
    phaseRef.current = "loading";
    setPhase("loading");
    setJobs([]);
    setPending("");
    setProblem("");
    setBeat(null);
    selectWorkflow(WORKFLOW);
    setDirection("");
    setSeedText(DEFAULT_SEED);
    setConsentStamp("");
    setChosenJobId("");
    setUnresolved(false);
    setWaiting([]);
    return () => {
      mountRef.current += 1;
      guard.endChoice();
    };
  }, [identity]);

  /** One saved motion read, adopted only while it is still the newest one. */
  async function readJobs(): Promise<
    { kind: "view"; view: MotionView } | { kind: "failed" } | { kind: "stale" }
  > {
    const mount = mountRef.current;
    const token = loadRef.current + 1;
    loadRef.current = token;
    const current = () => mountRef.current === mount && loadRef.current === token;
    try {
      const response = await fetch(motionUrl, { cache: "no-store" });
      if (!current()) return { kind: "stale" };
      const data = await readEnvelope(response, 200);
      if (!current()) return { kind: "stale" };
      if (!validMotionView(data, revisionId)) throw Error("Invalid motion view");
      return { kind: "view", view: data };
    } catch {
      return current() ? { kind: "failed" } : { kind: "stale" };
    }
  }

  function applyJobs(next: MotionView) {
    phaseRef.current = "ready";
    setJobs(next.jobs);
    setPhase("ready");
  }

  /** Read the saved attempts; true only for a confirmed view. */
  async function loadJobs(): Promise<boolean> {
    const result = await readJobs();
    if (result.kind !== "view") return false;
    applyJobs(result.view);
    return true;
  }

  useEffect(() => {
    if (!offered) return;
    const mount = mountRef.current;
    void (async () => {
      const confirmed = await loadJobs();
      if (mountRef.current !== mount || confirmed) return;
      // A failed first read is the only one that hides the panel; a failed
      // refresh keeps the confirmed attempts of this revision on screen.
      if (phaseRef.current === "ready") {
        setProblem(REFRESH_MESSAGE);
        return;
      }
      setPhase("unknown");
      setProblem(UNAVAILABLE_MESSAGE);
    })();
    // The version and the board's eligibility are the signal; refs hold state.
  }, [offered, refreshKey, identity]);

  /** An explicit manual read of the saved attempts. */
  async function refresh() {
    if (busyRef.current || !offered) return;
    busyRef.current = true;
    setPending("load");
    setProblem("");
    const mount = mountRef.current;
    try {
      const confirmed = await loadJobs();
      if (mountRef.current !== mount) return;
      if (!confirmed) {
        setProblem(
          phaseRef.current === "ready" ? REFRESH_MESSAGE : UNAVAILABLE_MESSAGE,
        );
        if (phaseRef.current !== "ready") setPhase("unknown");
      }
    } finally {
      if (mountRef.current === mount) {
        busyRef.current = false;
        setPending("");
      }
    }
  }

  /** Adopt one job a request produced, unless its source already moved on. */
  function adoptQueued(job: MotionJob, request: QueueMotion) {
    const shown = viewRef.current.slots[request.beat] ?? null;
    if (shown !== request.sourceAssetId) return;
    setJobs((current) =>
      current.some((item) => item.id === job.id) ? current : [...current, job],
    );
    setWaiting((current) =>
      current.filter((item) => item.requestId !== request.requestId),
    );
    setDirection("");
    setChosenJobId("");
    setConsent(false);
  }

  /**
   * Send one queue request. A confirmed job is adopted at once; a refusal
   * keeps the panel's confirmed view; an uncertain outcome retains the exact
   * request and its ID so an explicit replay can reconcile it.
   */
  async function submit(request: QueueMotion, replay: boolean) {
    busyRef.current = true;
    setPending("queue");
    setProblem("");
    const mount = mountRef.current;
    const token = writeRef.current + 1;
    writeRef.current = token;
    const current = () => mountRef.current === mount && writeRef.current === token;
    let outcome: "job" | "rejected" | "uncertain" = "uncertain";
    let created: MotionJob | null = null;
    try {
      const response = await fetch(motionUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        cache: "no-store",
      });
      if (!current()) return;
      if (response.status === 409) {
        outcome = "rejected";
      } else {
        try {
          const data = await readEnvelope(response, 200);
          if (
            current() &&
            validJob(data, revisionId) &&
            sameRequest(data, request)
          ) {
            created = data;
            outcome = "job";
          }
        } catch {
          outcome = "uncertain";
        }
      }
    } catch {
      outcome = "uncertain";
    }
    try {
      if (!current()) return;
      if (outcome === "job" && created !== null) {
        if (!replay) {
          adoptQueued(created, request);
          return;
        }
        // Recovery replays the exact retained request: its original job is
        // recovered by the ID the reply names, then the saved view is read
        // again — even when that job is already terminal. Direction and seed
        // are never used to match it.
        const recovered = await readJobs();
        if (!current()) return;
        if (recovered.kind !== "view") {
          setProblem(RECOVERY_MESSAGE);
          return;
        }
        const found = recovered.view.jobs.find((job) => job.id === created?.id);
        if (found === undefined) {
          setProblem(RECOVERY_MESSAGE);
          return;
        }
        applyJobs(recovered.view);
        setWaiting((current) =>
          current.filter((item) => item.requestId !== request.requestId),
        );
        setDirection("");
        setChosenJobId("");
        setConsent(false);
        return;
      }
      if (outcome === "rejected") {
        // A definitive refusal is not a request to replay; the saved view is
        // read again so the creator sees what the store actually holds.
        setWaiting((current) =>
          current.filter((item) => item.requestId !== request.requestId),
        );
        setProblem(QUEUE_CONFLICT_MESSAGE);
        await loadJobs();
        return;
      }
      setWaiting((current) =>
        current.some((item) => item.requestId === request.requestId)
          ? current
          : [...current, request],
      );
      setProblem(QUEUE_AMBIGUOUS_MESSAGE);
    } finally {
      if (mountRef.current === mount && writeRef.current === token) {
        busyRef.current = false;
        setPending("");
      }
    }
  }

  const leaveWarning = waiting.length || unresolved || pending === "queue" || pending === "choice"
    ? "A motion request is unconfirmed. Leaving can lose the recovery controls and will not cancel the job. Leave anyway?"
    : direction || seedText !== DEFAULT_SEED || workflow !== WORKFLOW
      ? "Discard the unsaved motion settings?"
      : "";
  useEffect(() => {
    onLeaveWarning?.(leaveWarning);
    return () => onLeaveWarning?.("");
  }, [onLeaveWarning, leaveWarning]);

  const trimmedDirection = directionValue(direction);
  const seed = seedValue(seedText);
  const liveJob =
    activeBeat === null
      ? undefined
      : jobs.find(
          (job) =>
            job.beat === activeBeat &&
            (job.state === "queued" || job.state === "running"),
        );
  const blocked = waiting.some((item) => item.beat === activeBeat);
  const canQueue =
    phase === "ready" &&
    pending === "" &&
    !unresolved &&
    !mediaPending &&
    source !== null &&
    activeBeat !== null &&
    trimmedDirection !== null &&
    seed !== null &&
    consent &&
    liveJob === undefined &&
    !blocked;

  function queueMotion() {
    if (busyRef.current || guard.mediaBusy() || !canQueue) return;
    if (
      source === null ||
      activeBeat === null ||
      trimmedDirection === null ||
      seed === null
    ) {
      return;
    }
    void submit(
      {
        requestId: randomUuid(),
        beat: activeBeat,
        sourceAssetId: source.id,
        direction: trimmedDirection,
        seed,
        workflow,
        allowTransfer: true,
      },
      false,
    );
  }

  /** Replay the exact retained request, then re-read the saved view by ID. */
  function recover(request: QueueMotion) {
    if (busyRef.current) return;
    void submit(request, true);
  }

  /**
   * Re-read both authoritative views after a choice that could not be adopted.
   * The doubt is cleared only when the media view and the motion view were
   * both confirmed; otherwise the panel stays unresolved and offers only a
   * refresh, never another choice.
   */
  async function reconcile(finalMessage: string): Promise<boolean> {
    const mount = mountRef.current;
    const media = await onReloadView();
    if (mountRef.current !== mount) return false;
    const motion = await loadJobs();
    if (mountRef.current !== mount) return false;
    if (media && motion) {
      setUnresolved(false);
      setProblem(finalMessage);
      return true;
    }
    // The unresolved warning is its own persistent alert: transient problem
    // text (and switching beats) never takes the recovery action away.
    setUnresolved(true);
    setProblem("");
    return false;
  }

  /** A refresh-only recovery: read both views again, then re-enable choices. */
  async function recoverChoice() {
    if (busyRef.current || !offered) return;
    // Recovery reads the shared saved media view, so it takes the same single
    // mutation guard as a choice: an ordinary assignment may not overlap the
    // read whose answer could otherwise advance the generation first.
    if (guard.mediaBusy() || !guard.beginChoice()) return;
    busyRef.current = true;
    setPending("reconcile");
    setProblem("");
    const mount = mountRef.current;
    try {
      await reconcile("");
    } finally {
      if (mountRef.current === mount) {
        busyRef.current = false;
        setPending("");
        guard.endChoice();
      }
    }
  }

  /**
   * Select the clip or restore the still of one ready job. The displayed
   * expected slot travels with the choice; the returned view is adopted only
   * when it shows that exact result and the media it was based on is still
   * the displayed state. A refusal, an uncertain answer or a reply that
   * outlived a newer confirmed media view reloads both views without
   * replacing the newer one and without repeating the mutation.
   */
  async function choose(action: MotionChoice["action"], job: MotionJob) {
    if (busyRef.current || unresolved || guard.mediaBusy() || !offered) return;
    const baselineView = guard.view();
    const baseline = guard.generation();
    const expectedAssetId = baselineView?.slots[job.beat] ?? null;
    if (baselineView === null || expectedAssetId === null) return;
    if (!guard.beginChoice()) return;
    busyRef.current = true;
    setPending("choice");
    setProblem("");
    const mount = mountRef.current;
    const token = writeRef.current + 1;
    writeRef.current = token;
    const current = () => mountRef.current === mount && writeRef.current === token;
    let outcome: "adopted" | "refused" | "uncertain" | "stale" = "uncertain";
    let next: MediaView | null = null;
    try {
      const body: MotionChoice = { action, expectedAssetId };
      const response = await fetch(
        `${motionUrl}/${encodeURIComponent(job.id)}/choice`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          cache: "no-store",
        },
      );
      if (!current()) return;
      if (response.status === 409) {
        outcome = "refused";
      } else {
        try {
          const data = await readEnvelope(response, 200);
          if (!current()) return;
          if (
            validMediaView(data, revisionId) &&
            confirmsChoice(data, action, job, expectedAssetId)
          ) {
            const shown = guard.view();
            if (
              guard.generation() === baseline &&
              shown !== null &&
              (shown.slots[job.beat] ?? null) === expectedAssetId
            ) {
              next = data;
              outcome = "adopted";
            } else {
              // The displayed saved media moved on while this reply was in
              // flight: it belongs to the earlier state and must not replace
              // the newer confirmed selection.
              outcome = "stale";
            }
          }
        } catch {
          outcome = "uncertain";
        }
      }
    } catch {
      outcome = "uncertain";
    }
    try {
      if (!current()) return;
      if (outcome === "adopted" && next !== null) {
        if (onAdoptView(next, baseline)) {
          setProblem("");
          setUnresolved(false);
          return;
        }
        outcome = "stale";
      }
      const message =
        outcome === "refused"
          ? CHOICE_CONFLICT_MESSAGE
          : outcome === "stale"
            ? CHOICE_STALE_MESSAGE
            : CHOICE_AMBIGUOUS_MESSAGE;
      await reconcile(message);
    } finally {
      if (mountRef.current === mount) {
        if (writeRef.current === token) {
          busyRef.current = false;
          setPending("");
        }
        guard.endChoice();
      }
    }
  }

  if (!offered || activeBeat === null) return null;

  // The candidates this beat can compare: the clip already assigned to it, or
  // every ready attempt that animated the still this beat still holds. An
  // explicit choice by job ID wins over the newest attempt; without one the
  // newest ready attempt of the still is shown.
  const readyMatches =
    source === null
      ? []
      : jobs.filter(
          (job) =>
            job.beat === activeBeat &&
            job.sourceAssetId === source.id &&
            job.state === "ready",
        );
  const chosenReady =
    chosenJobId === ""
      ? undefined
      : readyMatches.find((job) => job.id === chosenJobId);
  const candidate: MotionJob | null = (() => {
    if (assignedClip !== null) {
      const provenance = generatedOf(assignedClip);
      const found = jobs.find((job) => job.id === provenance?.jobId);
      if (
        found === undefined ||
        found.state !== "ready" ||
        found.beat !== activeBeat ||
        found.revisionId !== revisionId ||
        found.sourceAssetId !== provenance?.sourceAssetId ||
        found.workflow !== provenance?.workflow
      ) {
        return null;
      }
      return found;
    }
    if (source === null) return null;
    if (chosenReady !== undefined) return chosenReady;
    return readyMatches.length === 0 ? null : readyMatches[readyMatches.length - 1];
  })();
  const candidateAction: MotionChoice["action"] | null =
    candidate === null ? null : assignedClip !== null ? "restore" : "use";
  const candidateSourceName =
    candidate === null
      ? ""
      : (view.assets.find((asset) => asset.id === candidate.sourceAssetId)?.name ?? "");

  return (
    <section
      className="motion-panel"
      data-role="motion"
      data-topic-id={topicId}
      data-revision-id={revisionId}
      data-beat={activeBeat}
      data-phase={phase}
      aria-label="Motion"
    >
      <h5>Motion</h5>
      {phase === "loading" && (
        <p className="info" role="status" data-role="motion-pending">
          Loading motion…
        </p>
      )}
      {phase === "unknown" && (
        <div className="alert panel" role="alert" data-role="motion-unknown">
          <p>{problem === "" ? UNAVAILABLE_MESSAGE : problem}</p>
          <button
            type="button"
            className="secondary"
            data-role="motion-refresh"
            onClick={() => void refresh()}
            disabled={pending !== ""}
          >
            Refresh
          </button>
        </div>
      )}
      {phase === "ready" && (
        <>
          {pending !== "" && (
            <p className="info" role="status" data-role="motion-pending">
              {pending === "queue"
                ? "Queueing motion…"
                : pending === "choice"
                  ? "Saving motion choice…"
                  : "Refreshing motion…"}
            </p>
          )}
          {problem !== "" && (
            <div className="alert panel" role="alert" data-role="motion-problem">
              <p>{problem}</p>
            </div>
          )}
          {unresolved && (
            <div
              className="alert panel"
              role="alert"
              data-role="motion-unresolved"
            >
              <p>{CHOICE_UNRESOLVED_MESSAGE}</p>
              <button
                type="button"
                className="secondary"
                data-role="motion-reconcile"
                disabled={pending !== "" || mediaPending}
                onClick={() => void recoverChoice()}
              >
                Refresh both views
              </button>
            </div>
          )}
          <div className="motion-beat">
            <label>
              Beat
              <select
                data-role="motion-beat"
                aria-label="Motion beat"
                value={activeBeat}
                disabled={pending !== ""}
                onChange={(event) => {
                  const next = event.target.value;
                  if (!isMotionBeat(next)) return;
                  setProblem("");
                  setBeat(next);
                }}
              >
                {beatOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {source !== null && (
            <>
              <label>ComfyUI model and workflow
                <select aria-label="ComfyUI model and workflow" value={workflow}
                  disabled={pending !== "" || mediaPending}
                  onChange={event => {
                    if (isProfile(event.target.value)) {
                      selectWorkflow(event.target.value);
                      setConsent(false);
                    }
                  }}>
                  {Object.entries(profiles).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <p className="info">{workflow === "wan22-a14b-v1"
                ? "Experimental. Requires two 14B weights, the Wan 2.1 VAE and operator enablement. Confirm capacity first."
                : workflow === "wan22-5b-shift5-v1"
                  ? "Experimental. Compare shift 5 against standard shift 8 with the same still and seed."
                  : "Standard uses 20 steps and shift 8."} Worker availability is unverified. Queue only for a supervised run.</p>
              <MotionPlanner
                key={consentStampNow}
                beat={activeBeat}
                scene={scenes[VISUAL_BEATS.indexOf(activeBeat)]}
                url={`${motionUrl}/still/${encodeURIComponent(source.id)}`}
                disabled={pending !== "" || mediaPending}
                apply={(text) => {
                  setSuggestedFor(consentStampNow);
                  setDirection(text);
                  setConsent(false);
                }}
              />
              <div className="motion-fields">
                <label>
                  Direction
                  <textarea
                    data-role="motion-direction"
                    value={direction}
                    disabled={pending !== ""}
                    onChange={(event) => {
                      setSuggestedFor("");
                      setDirection(event.target.value);
                    }}
                  />
                </label>
                <label>
                  Seed
                  <input
                    data-role="motion-seed"
                    inputMode="numeric"
                    value={seedText}
                    disabled={pending !== ""}
                    onChange={(event) => setSeedText(event.target.value)}
                  />
                </label>
              </div>
              {direction !== "" && trimmedDirection === null && (
                <p
                  className="alert"
                  role="alert"
                  data-role="motion-direction-error"
                >
                  Enter a direction of 1 to 500 characters.
                </p>
              )}
              {seedText !== "" && seed === null && (
                <p className="alert" role="alert" data-role="motion-seed-error">
                  Enter a whole seed from 0 to 2147483647.
                </p>
              )}
              <div
                className="motion-preview"
                data-role="motion-preview"
                data-beat={activeBeat}
                data-source-asset-id={source.id}
                data-seed={seed === null ? "" : String(seed)}
                data-workflow={workflow}
                aria-label="Motion request preview"
              >
                <p>
                  Source <span data-part="motion-source-name">{source.name}</span>{" "}
                  · <span data-part="motion-source-id">{source.id}</span>
                </p>
                <p>
                  Rights <span data-part="motion-rights">{source.rights}</span>
                </p>
                <p>
                  Beat <span data-part="motion-beat">{activeBeat}</span>
                </p>
                <p>
                  Direction{" "}
                  <span data-part="motion-direction">
                    {trimmedDirection ?? ""}
                  </span>
                </p>
                <p>
                  Seed{" "}
                  <span data-part="motion-seed">
                    {seed === null ? "" : String(seed)}
                  </span>
                </p>
                <p>
                  Workflow{" "}
                  <span data-part="motion-workflow">{workflow}</span>
                </p>
                <p>
                  Destination{" "}
                  <span data-part="motion-destination">{DESTINATION}</span>
                </p>
                <p className="info" data-part="motion-retention">
                  {RETENTION_NOTICE}
                </p>
                <label className="motion-consent">
                  <input
                    type="checkbox"
                    data-role="motion-consent"
                    checked={consent}
                    disabled={pending !== ""}
                    onChange={(event) => setConsent(event.target.checked)}
                  />
                  <span data-part="motion-consent-label">{CONSENT_LABEL}</span>
                </label>
                <div className="outputs-actions">
                  <button
                    type="button"
                    className="primary"
                    data-role="motion-queue"
                    disabled={!canQueue}
                    onClick={queueMotion}
                  >
                    Queue motion
                  </button>
                </div>
                {liveJob !== undefined && (
                  <p className="info" data-role="motion-blocked">
                    {LIVE_BLOCKED_MESSAGE}
                  </p>
                )}
              </div>
            </>
          )}
          {waiting.map((request) => (
            <div
              key={request.requestId}
              className="alert panel"
              role="alert"
              data-role="motion-waiting"
              data-beat={request.beat}
            >
              <p>
                The request for {request.beat} could not be confirmed. Nothing
                is sent again automatically; replay the same request to
                reconcile it.
              </p>
              <button
                type="button"
                className="secondary"
                data-role="motion-retry"
                disabled={pending !== ""}
                onClick={() => recover(request)}
              >
                Replay request
              </button>
            </div>
          ))}
          {candidate !== null && candidateAction !== null && (
            <section
              className="motion-compare"
              data-role="motion-compare"
              data-job-id={candidate.id}
              data-beat={candidate.beat}
              aria-label="Motion comparison"
            >
              <h6>Compare</h6>
              <p>{profiles[candidate.workflow]} · Seed {candidate.seed}</p>
              <figure>
                <img
                  data-role="motion-source-image"
                  src={`${motionUrl}/${encodeURIComponent(candidate.id)}/source`}
                  alt={`Source still ${candidateSourceName}`}
                />
                <figcaption>
                  Source ·{" "}
                  <span data-part="motion-source-caption">
                    {candidateSourceName}
                  </span>
                </figcaption>
              </figure>
              <figure>
                <video
                  data-role="motion-clip"
                  src={`${motionUrl}/${encodeURIComponent(candidate.id)}/clip`}
                  loop
                  muted
                  playsInline
                  controls
                  preload="metadata"
                />
                <figcaption>
                  <span data-role="motion-generated-label">
                    {GENERATED_LABEL}
                  </span>
                </figcaption>
              </figure>
              <MotionReview
                url={motionUrl}
                job={candidate}
                peers={jobs.filter(j => j.state === "ready" && j.beat === candidate.beat && j.sourceAssetId === candidate.sourceAssetId)}
              />
              <p className="info" data-role="motion-artifact-warning">
                {ARTIFACT_WARNING}
              </p>
              <div className="outputs-actions">
                {candidateAction === "use" ? (
                  <button
                    type="button"
                    className="primary"
                    data-role="motion-use"
                    disabled={pending !== "" || unresolved || mediaPending}
                    onClick={() => void choose("use", candidate)}
                  >
                    Use clip
                  </button>
                ) : (
                  <button
                    type="button"
                    className="secondary"
                    data-role="motion-restore"
                    disabled={pending !== "" || unresolved || mediaPending}
                    onClick={() => void choose("restore", candidate)}
                  >
                    Restore still
                  </button>
                )}
              </div>
            </section>
          )}
          {jobs.length === 0 ? (
            <p className="info" data-role="motion-empty">
              No motion attempts yet.
            </p>
          ) : (
            <ul className="motion-jobs" data-role="motion-jobs">
              {jobs.map((job) => (
                <li
                  key={job.id}
                  data-role="motion-job"
                  data-job-id={job.id}
                  data-beat={job.beat}
                  data-state={job.state}
                  data-source-asset-id={job.sourceAssetId}
                  data-asset-id={job.assetId ?? ""}
                >
                  <span data-part="job-beat">{job.beat}</span> ·{" "}
                  <span data-part="job-state">{STATE_LABELS[job.state]}</span> ·
                  seed <span data-part="job-seed">{job.seed}</span> · {profiles[job.workflow]}
                  {source !== null &&
                    job.state === "ready" &&
                    job.beat === activeBeat &&
                    job.sourceAssetId === source.id && (
                      <button
                        type="button"
                        className="secondary"
                        data-role="motion-job-select"
                        data-job-id={job.id}
                        aria-label={`Compare ${job.beat} motion attempt ${job.id}`}
                        aria-pressed={candidate?.id === job.id}
                        disabled={pending !== "" || unresolved || mediaPending}
                        onClick={() => setChosenJobId(job.id)}
                      >
                        {candidate?.id === job.id ? "Comparing" : "Compare"}
                      </button>
                    )}
                  {job.state === "interrupted" && (
                    <p
                      className="info"
                      data-role="motion-interrupted-warning"
                    >
                      {INTERRUPTED_WARNING}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
