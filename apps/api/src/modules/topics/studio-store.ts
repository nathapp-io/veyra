import { createHash, randomUUID } from "node:crypto";
import { overlaps } from "./studio-terms";
import type {
  Claim, PreviewBoard, ResearchSource, RunProgress, StudioBlock, StudioBrief, StudioCandidate, StudioCitation, StudioCitationRefs, StudioEditAction, StudioExampleAction, StudioNextAction, StudioPrepare, StudioResumeAction, StudioReviseAction, StudioSceneGraphic, StudioStageKey, StudioStopAction, Style, Topic, TopicInput,
} from "@veyra/contracts";
import type { AutomaticOrigin } from "../automation/standing";
import { studioEdited } from "./studio-edit";
import { NARRATION_BEATS } from "./narration-view";
import type { StoredRevision, StoredSnapshot } from "./brief-view";

/** Private persistence types, not browser DTOs. Only preparation may admit consent. */
export type StudioJson = null | boolean | number | string | StudioJson[] | { [key: string]: StudioJson };
export type StudioHeads = { Post: string | null; Video: string | null };
export interface StudioStartInput {
  requestId: string;
  topicId: string | null;
  topic: TopicInput;
  expectedHeads: StudioHeads;
  /** The brand of a new topic, dropped when it was deleted meanwhile. */
  brandId?: string;
  /** Preparation's guard; null only when atomically creating a new topic. */
  expectedScopeDigest: string | null;
  consent: { inputDigest: string; expiresAt: number };
  /**
   * Canonical browser wire submission (route, request id, token, consent).
   * The durable replay key for identical retries after a restart or after the
   * receipt's consent elapsed. Never accepted from the browser directly.
   */
  startKey?: string;
  /** Frozen server receipt, never accepted from the browser. */
  preparation?: StudioPrepare;
  /** Set only when Veyra starts the run under a standing consent. */
  auto?: AutomaticOrigin;
}
export interface StudioStepInput {
  stage: StudioStageKey;
  scene: string | null;
  inputDigest: string;
  dependencies: string[];
  inputs: StudioJson;
  billable: boolean;
}
/**
 * A claim names the generation and consent the planner observed. A plan built
 * from an older generation or an older consent never claims work, so a lost
 * race to a stop/resume or revision cannot dispatch under the new consent.
 */
export interface StudioClaim extends StudioStepInput {
  generation: number;
  consentDigest: string;
}
export interface StudioVisualBinding { assetId: string | null; sceneDigest: string }
export interface StudioStep extends StudioStepInput {
  /** Small frozen descriptor retained without the media body for lease/rejection checks. */
  visualBinding?: StudioVisualBinding;
  /** Historical steps remain immutable except for this invalidation marker. */
  invalidated?: boolean;
  consentDigest: string;
  key: string;
  generation: number;
  state: "running" | "done" | "retry";
  jobId: string;
  attempts: number;
  leaseId: string;
  leaseExpiresAt: number;
  outputDigest: string | null;
  result: StudioJson;
  /** Digest of the frozen inputs, so a retrying claim never loads stored media. */
  inputsDigest: string;
}
export interface StudioPromotion {
  revisionId: string;
  candidateDigest: string;
  textDigest: string;
  short: string;
  shortDigest: string;
  jobId: string | null;
  coverDigest: string | null;
  approvedDigest?: string;
  cutApproved?: boolean;
}
/**
 * One persisted, scene-specific footage binding. The library is fixed for the
 * run at its first dispatch, so a later import never reshuffles the five scenes
 * and a pinned asset that stops qualifying is replaced explicitly here.
 */
export interface StudioVisualSelection {
  /** Generation that pinned the selection; a restyle re-pins a new one. */
  generation: number;
  style: Style;
  /** Library asset id per scene beat, in scene order; null draws an original illustration. */
  beats: (string | null)[];
}
export interface StudioRun {
  /** Reviewed selection bindings; older receipts retain earlier decisions. */
  promoted?: Partial<Record<"Post" | "Video", StudioPromotion>>;
  topicId: string;
  runId: string;
  version: number;
  generation: number;
  status: "queued" | "running" | "blocked" | "stopped" | "review";
  preparation?: StudioPrepare;
  blocker?: { nextAction: StudioNextAction; citations: StudioCitation[] };
  reason: string | null;
  topic: TopicInput;
  heads: StudioHeads;
  scopeDigest: string;
  /** The saved topic of the last renewal. The run itself may have another style since. */
  savedTopic?: TopicInput;
  consent: StudioStartInput["consent"];
  steps: StudioStep[];
  /** Append-only versions, never the official output histories. */
  candidates: StudioCandidate[];
  sceneSpeeds?: Record<string, number>;
  /** Pinned library footage for the five visual beats, once a run has dispatched one. */
  visualSelection?: StudioVisualSelection;
  /** Worker rejections apply only to the exact scene content that was attempted. */
  visualRejections?: { scene: string; sceneDigest: string; assetId: string }[];
  /** Brief candidate whose example the creator accepted. */
  acceptedExample?: string;
  /** The example the creator asked for by name; they still decide whether the next brief got it right. */
  wantedExample?: string;
  /** What the creator asked the main answer to say; it holds until they change it. */
  wantedAnswer?: string;
  /** The last few corrections the creator typed, oldest first; every later stage follows them. */
  corrections?: string[];
  /** The AI's own example, kept while only the answer is written again. */
  keptExample?: string;
  /** What each example the creator turned down was about, so later text avoids it. */
  rejectedExamples?: string[];
  /** Scenes retaken after a failed speech check: once with clearer pauses, then once with a pause before the misheard word. */
  clearTakes?: { scene: string; lineDigest: string; word?: number }[];
  /** Digest of each drawing the creator worded, by scene. It is never replaced by library footage; a rewritten script no longer matches. */
  ownDrawings?: Record<string, string>;
  /** Canonical browser wire submission of the first start; internal replay key. */
  startKey?: string;
  /** Veyra started it. The digest names the consent it began with, so a creator's own renewal can be told apart. */
  auto?: AutomaticOrigin & { inputDigest: string };
}
export interface StudioInvalidation { stage: StudioStageKey; scene?: string }
export interface StudioActionInput {
  topicId: string;
  runId: string;
  payload: string;
  action: StudioStopAction | StudioResumeAction | StudioReviseAction | StudioExampleAction | StudioEditAction;
  renewal?: {
    start: StudioStartInput;
    preparation: StudioPrepare;
    invalidate: StudioInvalidation[];
    pace?: { scene: string; speed: number };
  };
}
/** Historical bytes stay available privately; scheduling and review use only live dependencies. */
export const studioActiveSteps = (run: StudioRun): StudioStep[] => run.steps.filter(s => !s.invalidated);
/** The style this run currently produces, including a run-local style change. */
export const studioRunStyle = (run: StudioRun): Style | undefined => run.topic.style ?? run.preparation?.topic.style;
/** Zero-based scenes whose pinned visual is library footage instead of a drawing. */
export const studioFootageScenes = (run: StudioRun): number[] => run.visualSelection?.style !== studioRunStyle(run) ? [] :
  run.visualSelection?.beats.flatMap((id, index) => id === null ? [] : [index]) ?? [];
export const studioCompletions = (run: StudioRun): number => run.steps.filter(s => s.billable &&
  s.consentDigest === run.consent.inputDigest).reduce((n, s) => n + s.attempts, 0);
export const studioLatestCandidate = (run: StudioRun, output: StudioCandidate["output"]): StudioCandidate | null =>
  run.candidates.findLast(c => c.output === output && !c.dependencies.some(key => run.steps.some(s => s.key === key && s.invalidated))) ?? null;
/**
 * The brief whose example still needs the creator, or null. Nothing is written
 * from an example until it is accepted; a run already past that point is not
 * asked again.
 */
export function studioPendingExample(run: StudioRun): Extract<StudioCandidate, { output: "Brief" }> | null {
  const brief = studioLatestCandidate(run, "Brief");
  if (brief?.output !== "Brief" || run.acceptedExample === brief.id) return null;
  // Copy that is finished, or was already being written, is past this decision.
  return studioActiveSteps(run).some(step => step.state !== "retry" && (step.stage === "post" || step.stage === "storyboard")) ? null : brief;
}
/** The part of a stored run the topic library needs; it carries no copy. */
export type StudioRunOutline = Pick<StudioRun, "generation" | "version" | "status" | "heads" | "consent" | "acceptedExample" | "auto"> & {
  candidates: Pick<StudioCandidate, "id" | "output" | "dependencies">[];
  steps: Pick<StudioStep, "key" | "stage" | "state" | "invalidated">[];
};
/**
 * Where the current run stands, for the topic library. A run that waits for the
 * creator, or whose saved outputs or consent moved on, reads as blocked. Changed
 * evidence and worker trouble are only seen when the run itself is opened.
 */
export function studioRunProgress(outline: StudioRunOutline, heads: StudioHeads, now: number): RunProgress {
  const run = outline as StudioRun;
  const live = run.status === "queued" || run.status === "running";
  const held = run.status !== "stopped" && studioCanonical(run.heads) !== studioCanonical(heads);
  const example = live && studioPendingExample(run) !== null;
  const waiting = example || (live && run.consent.expiresAt <= now);
  return {
    status: held || waiting ? "blocked" : run.status,
    post: studioLatestCandidate(run, "Post") !== null,
    video: studioLatestCandidate(run, "Video") !== null,
    ...(example ? { example } : {}),
    ...(held ? { held } : {}),
    mark: run.generation + "." + run.version,
    ...(run.auto ? { auto: true as const } : {}),
  };
}
/**
 * Projects one stored candidate for a read. A candidate written before typed
 * assertion references existed is reported as shape 1 with its copy and
 * recorded citations only: the review shows an explicit unmapped state instead
 * of borrowing references it never recorded. Stored bytes are never rewritten.
 */
export function studioCandidateView(stored: StudioCandidate | null, format?: TopicInput["format"]): StudioCandidate | null {
  if (stored === null) return null;
  const raw = stored as unknown as Record<string, unknown>;
  const base = { id: stored.id, runId: stored.runId, version: stored.version, inputDigest: stored.inputDigest,
    dependencies: stored.dependencies, citations: stored.citations };
  if (raw.output === "Brief") return { ...base, shape: 2, output: "Brief", brief: raw.brief as StudioBrief };
  const shortBlocks = Array.isArray(raw.shortBlocks) ? raw.shortBlocks as StudioBlock[] : [];
  const short = raw.short as string;
  if (raw.output === "Post") {
    const blocks = raw.blocks as StudioBlock[];
    return shortBlocks.length > 0
      ? { ...base, shape: 2, output: "Post", blocks, short, shortBlocks }
      : { ...base, shape: 1, output: "Post", blocks, short };
  }
  const storyboard = raw.storyboard as PreviewBoard;
  const sceneCitations = raw.sceneCitations;
  const mapped = shortBlocks.length > 0 && Array.isArray(sceneCitations) && sceneCitations.length === 5 &&
    sceneCitations.every(list => Array.isArray(list) && list.length > 0 && list.every(id => typeof id === "string"));
  const owner = raw.shortCitationOwner === "Post" || raw.shortCitationOwner === "Video" ? raw.shortCitationOwner :
    format === "Both" ? "Post" : format === "Video" ? "Video" : null;
  return mapped && owner !== null
    ? { ...base, shape: 2, output: "Video", storyboard, short, shortBlocks,
        shortCitationOwner: owner, sceneCitations: sceneCitations as StudioCitationRefs[],
        ...(Array.isArray(raw.sceneGraphics) && raw.sceneGraphics.length === 5 ? { sceneGraphics: raw.sceneGraphics as (StudioSceneGraphic | null)[] } : {}) }
    : { ...base, shape: 1, output: "Video", storyboard, short };
}
export interface StudioFinish {
  leaseId: string;
  generation: number;
  inputDigest: string;
  outputDigest: string;
  result: StudioJson;
  candidate?: StudioCandidate;
}
export interface StudioConflict { conflict: true }
export type StudioResult = StudioRun | StudioConflict | null;
export interface StudioStore {
  commitStudioReview(run: StudioRun, requestId: string, payload: string): Promise<StudioResult>;
  readStudioAction(topicId: string, runId: string, requestId: string, payload: string): Promise<StudioResult>;
  /** Durable start receipt lookup by request id and canonical wire submission. */
  readStudioStart(requestId: string, startKey: string): Promise<StudioResult>;
  applyStudioAction(input: StudioActionInput): Promise<StudioResult>;
  listStudioRuns(): Promise<{ topicId: string; runId: string }[]>;
  setStudioState(topicId: string, runId: string, expectedVersion: number, status: "blocked" | "review", reason: string | null, blocker?: StudioRun["blocker"]): Promise<StudioResult>;
  /** Releases one step for another attempt. After the third, the run blocks with `last`, the reason it failed. */
  retryStudioStep(topicId: string, runId: string, key: string, leaseId: string, last?: { reason: string; blocker: NonNullable<StudioRun["blocker"]> }): Promise<boolean>;
  readStudioScope(topicId: string): Promise<StudioScope | null>;
  startRun(input: StudioStartInput): Promise<StudioResult>;
  readRun(topicId: string, runId?: string): Promise<StudioRun | null>;
  /** Scheduling metadata of one run (or the topic's current run); never a step body. */
  readRunMeta(topicId: string, runId?: string): Promise<StudioRun | null>;
  /** Only the named step bodies of one run, so one operation never loads the rest. */
  readStudioBodies(topicId: string, runId: string, keys: readonly string[]): Promise<StudioStepBodyRecord[]>;
  /** Indexed lookup of the run and step that own one dispatched worker job. */
  readStudioJob(jobId: string): Promise<StudioJobOwner | null>;
  /** Atomically pins the scene-specific footage selection of one run. */
  selectStudioVisuals(topicId: string, runId: string, selection: StudioVisualSelection, expected: StudioVisualSelection | null): Promise<StudioResult>;
  /** Rejects just one leased scene binding; preserves all other qualifying bindings. */
  rejectStudioVisual(topicId: string, runId: string, key: string, leaseId: string): Promise<boolean>;
  /** Discards one scene's take after a failed speech check so it is narrated once more; false the second time. */
  retakeStudioScene(topicId: string, runId: string, key: string, leaseId: string, lineDigest: string, word?: number): Promise<boolean>;
  claimStep(topicId: string, runId: string, input: StudioClaim): Promise<StudioStep | null>;
  renewStep(topicId: string, runId: string, key: string, leaseId: string): Promise<boolean>;
  finishStep(topicId: string, runId: string, key: string, finish: StudioFinish): Promise<StudioResult>;
  stopRun(topicId: string, runId: string, expectedVersion: number): Promise<StudioResult>;
}
export interface StudioScope {
  topic: Topic;
  archived: boolean;
  heads: StudioHeads;
  /** Includes evidence loss counters, so loss followed by reverification still fences. */
  digest: string;
}
export interface StudioRequest {
  requestId: string;
  payload: string;
  receipt: StudioRun;
}
/** Immutable step bytes kept outside the scheduling aggregate. */
export interface StudioStepBody { inputs: StudioJson; result: StudioJson }
/** One stored step body addressed by its step key. */
export interface StudioStepBodyRecord extends StudioStepBody { key: string }
/** Where one dispatched worker job lives, found without scanning every run. */
export interface StudioJobOwner { topicId: string; runId: string; stepKey: string }
export interface StudioRunSummary { runId: string; generation: number; status: StudioRun["status"] }
export interface StudioTransaction {
  scope: StudioScope | null;
  /** Only the runs this operation asked for; never the whole topic history. */
  runs: StudioRun[];
  /** Cheap scheduling metadata for generation and one-active checks. */
  summaries: StudioRunSummary[];
  request: StudioRequest | null;
  newTopic: Topic | null;
  now: number;
  /** Marks one loaded run as changed so only that run is written back. */
  touch(run: StudioRun): void;
  /** Writes one step's immutable body bytes without rewriting its run. */
  writeBody(runId: string, key: string, patch: { inputs?: StudioJson; result?: StudioJson }): void;
  /** Step bodies this transaction explicitly asked for; empty for every other load. */
  stepBodies: Map<string, StudioStepBody>;
  /** Indexed owner of the worker job this transaction asked for, when it asked. */
  job: StudioJobOwner | null;
  /** Records the worker job of one newly claimed step in the lookup index. */
  indexJob(runId: string, stepKey: string, jobId: string): void;
}
/** What one transaction needs to read, so leases never load stored media. */
export type StudioLoad =
  | { runs: "none"; jobId?: string }
  | { runs: "summaries" }
  | { runs: "meta"; runId?: string; bodies?: readonly string[] }
  | { runs: "full"; runId?: string };
/** Callback is synchronous: no external work or dispatch inside a storage transaction. */
export type StudioTransact = <T>(topicId: string | null, requestId: string | null, load: StudioLoad,
  apply: (state: StudioTransaction) => T) => Promise<T>;

export const STUDIO_LEASE_MS = 45_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const studioUuid = (value: string) => UUID.test(value);
const conflict: StudioConflict = { conflict: true };

/** Stable order for request replay and input fencing, independent of JSON key order. */
export function studioCanonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(studioCanonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${studioCanonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
export const studioDigest = (value: unknown): string =>
  createHash("sha256").update(studioCanonical(value)).digest("hex");

/** The scheduling aggregate: every field except the immutable step bodies. */
export function studioStepMeta(run: StudioRun): StudioRun {
  return { ...run, steps: run.steps.map(step => ({ ...step, inputs: null, result: null })) };
}
/**
 * Reattaches stored bodies to a metadata aggregate; completed results never
 * change. An invalidated step keeps its recorded digests but not its bytes, so
 * one run reads the same on every path and a full read never carries a stale
 * generation's media.
 */
export function studioHydrateRun(meta: StudioRun, bodies: Map<string, StudioStepBody>): StudioRun {
  return { ...meta, steps: meta.steps.map(step => {
    if (step.invalidated) return { ...step, inputs: null, result: null };
    const body = bodies.get(step.key);
    if (!body) return step;
    return { ...step, inputs: body.inputs ?? null, result: step.state === "done" ? body.result ?? null : null };
  }) };
}
/** The same view every read returns: invalidated steps never carry their bytes. */
export const studioLiveRun = (run: StudioRun): StudioRun => ({ ...run, steps: run.steps.map(step =>
  step.invalidated ? { ...step, inputs: null, result: null } : step) });
/** Replay receipts keep scheduling metadata only; bodies stay in one place. */
export const studioReceipt = (run: StudioRun): StudioRun => studioStepMeta(run);

/**
 * The digest a claim compares to recognise a retry of the same frozen step. It
 * covers the frozen inputs, so a retry never has to load stored media to decide.
 */
export const studioStepInputsDigest = (step: Pick<StudioStepInput, "stage" | "scene" | "inputDigest" | "dependencies" | "inputs" | "billable">): string =>
  studioDigest({ stage: step.stage, scene: step.scene, inputDigest: step.inputDigest,
    dependencies: step.dependencies, inputs: step.inputs, billable: step.billable });

/** A stored run that still carries pre-blob inline bodies or no retry digest. */
export function studioNeedsLift(run: StudioRun): boolean {
  const raw = run as StudioRun & { steps?: unknown };
  return !Array.isArray(raw.steps) || raw.steps.some(step => {
    const item = step as StudioStep & { inputs?: StudioJson; result?: StudioJson };
    return (item.inputs ?? null) !== null || (item.result ?? null) !== null ||
      typeof item.inputsDigest !== "string" || item.inputsDigest === "" || typeof item.consentDigest !== "string";
  });
}

/**
 * Lifts one stored run to the current representation inside the caller's
 * transaction: bodies written inline before `studio_step_blobs` existed move to
 * their own rows, and a step stored before `inputsDigest` existed gets the
 * digest of its frozen inputs, so nothing already completed is lost or
 * unreachable from a later retry.
 */
export function studioLiftRun(run: StudioRun, stored: Map<string, StudioStepBody>): { run: StudioRun; bodies: Map<string, StudioStepBody>; lifted: boolean } {
  const bodies = new Map(stored);
  let lifted = false;
  const steps = (run.steps ?? []).map(step => {
    const inline = (step.inputs ?? null) !== null || (step.result ?? null) !== null;
    let body = bodies.get(step.key);
    if (inline) {
      lifted = true;
      body = { inputs: body?.inputs ?? step.inputs ?? null, result: body?.result ?? step.result ?? null };
      bodies.set(step.key, body);
    }
    let inputsDigest = typeof step.inputsDigest === "string" ? step.inputsDigest : "";
    if (inputsDigest === "") {
      lifted = true;
      inputsDigest = studioStepInputsDigest({ ...step, inputs: body?.inputs ?? null });
    }
    const consentDigest = typeof step.consentDigest === "string" ? step.consentDigest : run.consent.inputDigest;
    if (consentDigest !== step.consentDigest) lifted = true;
    return { ...step, inputs: null, result: null, inputsDigest, consentDigest };
  });
  return { run: { ...run, steps }, bodies, lifted };
}

/** Exact selection identity, including the generation that pinned it. */
export const studioSameVisuals = (pinned: StudioVisualSelection | undefined, next: StudioVisualSelection): boolean =>
  pinned !== undefined && pinned.generation === next.generation && pinned.style === next.style && studioCanonical(pinned.beats) === studioCanonical(next.beats);

/** The scene content a worker evaluated; timing-only changes need no new footage. */
export const studioVisualSceneDigest = (scene: { line: string; caption: string; note: string }): string =>
  studioDigest([scene.line, scene.caption, scene.note]);
/** Read only the descriptor, never duplicate base64 media into scheduling metadata. */
function visualBinding(inputs: StudioJson): StudioVisualBinding | undefined {
  const payload = (inputs as { payload?: { scene?: { line: string; caption: string; note: string }; asset?: { inputId?: string } | null } } | null)?.payload;
  if (!payload?.scene || !(payload.asset === null || typeof payload.asset?.inputId === "string")) return undefined;
  return { assetId: payload.asset?.inputId?.toLowerCase() ?? null, sceneDigest: studioVisualSceneDigest(payload.scene) };
}

/** Bodies attach to live steps only; an invalidated generation stays archived. */
export const studioActiveStepBodies = (run: StudioRun): string[] => studioActiveSteps(run).map(step => step.key);
/** Keeps only the bodies of the named steps, so one read never carries another generation's media. */
export function studioPickBodies(bodies: Map<string, StudioStepBody>, keys: readonly string[]): Map<string, StudioStepBody> {
  const keep = new Set(keys);
  return new Map([...bodies].filter(([key]) => keep.has(key)));
}

const topicInput = ({ title, format, style }: TopicInput): TopicInput =>
  format === "Post" ? { title, format } : { title, format, style };
/** Same normalized guard in both stores; caller holds the topic lock. */
export function studioScope(topic: Topic, archived: boolean, sources: ResearchSource[],
  claims: (Claim & { verificationLosses: number })[], snapshots: StoredSnapshot[],
  revisions: Pick<StoredRevision, "id" | "kind" | "version">[]): StudioScope {
  const sorted = <T extends { id: string }>(items: T[]) => [...items].sort((a, b) => a.id.localeCompare(b.id));
  const heads: StudioHeads = { Post: null, Video: null };
  for (const kind of ["Post", "Video"] as const) {
    heads[kind] = revisions.filter(r => r.kind === kind).sort((a, b) => b.version - a.version)[0]?.id ?? null;
  }
  return { topic, archived, heads, digest: studioDigest({ topic: topicInput(topic),
    sources: sorted(sources.map(({ id, kind, value }) => ({ id, kind, value }))),
    claims: sorted(claims.map(({ id, sourceId, text, status, verificationLosses }) => ({ id, sourceId, text, status, verificationLosses }))),
    snapshots: sorted(snapshots.map(({ id, version, direction, evidence }) => ({ id, version, direction, evidence }))),
  }) };
}
const owned = (state: StudioTransaction, runId?: string) => runId === undefined ?
  state.runs.toSorted((a, b) => a.generation - b.generation).at(-1) :
  state.runs.find(run => run.runId === runId.toLowerCase());
const live = (run: StudioRun, scope: StudioScope | null, now: number) =>
  scope !== null && !scope.archived && run.status !== "stopped" && run.status !== "blocked" &&
  run.scopeDigest === scope.digest && studioCanonical(run.heads) === studioCanonical(scope.heads) &&
  run.consent.expiresAt > now;
const leased = (run: StudioRun, step: StudioStep | undefined, lease: string, state: StudioTransaction) =>
  step !== undefined && !step.invalidated && step.state === "running" && step.leaseId === lease &&
  step.leaseExpiresAt > state.now && step.generation === run.generation && live(run, state.scope, state.now);

/** Archiving permanently fences dispatched work, even if the topic is later reopened. */
export function archiveStudioRun(run: StudioRun): void {
  if (run.status === "stopped") return;
  run.status = "stopped";
  run.reason = "Topic archived";
  run.version++;
}

/** Shared transitions: adapters serialize them with the same topic lock as manual edits. */
export function createStudioStore(transact: StudioTransact): Omit<StudioStore, "listStudioRuns"> {
  return {
    async commitStudioReview(run, requestId, payload) {
      return transact(run.topicId, requestId, { runs: "meta", runId: run.runId }, state => {
        const current = owned(state, run.runId);
        if (!current) return null;
        if (state.request || current.version + 1 !== run.version) return conflict;
        state.runs[state.runs.indexOf(current)] = structuredClone(run);
        state.touch(run);
        state.request = { requestId, payload, receipt: studioReceipt(run) };
        return structuredClone(run);
      });
    },
    async readStudioJob(jobId) {
      if (!studioUuid(jobId)) return null;
      return transact(null, null, { runs: "none", jobId: jobId.toLowerCase() }, state => state.job);
    },
    async readStudioAction(topicId, runId, requestId, payload) {
      return transact(topicId, requestId, { runs: "none" }, state => {
        if (state.request === null) return null;
        return state.request.payload === payload && state.request.receipt.topicId === topicId && state.request.receipt.runId === runId ? structuredClone(state.request.receipt) : conflict;
      });
    },
    async readStudioStart(requestId, startKey) {
      if (!studioUuid(requestId) || typeof startKey !== "string" || startKey === "") return null;
      return transact(null, requestId.toLowerCase(), { runs: "none" }, state => {
        if (state.request === null) return null;
        return state.request.receipt.startKey === startKey ? structuredClone(state.request.receipt) : conflict;
      });
    },
    async applyStudioAction(input) {
      const { topicId, runId, action, payload, renewal } = structuredClone(input);
      return transact(topicId, action.requestId, { runs: "full", runId }, state => {
        const run = owned(state, runId);
        if (!run) return null;
        if (state.request) return state.request.payload === payload && state.request.receipt.topicId === topicId && state.request.receipt.runId === runId ? structuredClone(state.request.receipt) : conflict;
        if (run.version !== action.expectedVersion || !state.scope || state.scope.archived) return conflict;
        if (action.kind === "stop") {
          if (run.status === "stopped") return conflict;
          run.status = "stopped"; run.reason = "Stopped by creator";
        } else if (action.kind === "example") {
          // The decision names the exact brief the creator read, and only a live run takes it.
          const pending = studioPendingExample(run);
          if (!live(run, state.scope, state.now) || pending === null || pending.id !== action.candidateId ||
              studioActiveSteps(run).some(step => step.state === "running")) return conflict;
          if (action.decision === "use") run.acceptedExample = pending.id;
          else {
            if (studioCompletions(run) >= 8) return conflict;
            const refused = action.decision === "answer" ? [] : [pending.brief.subject ?? pending.brief.example, ...(pending.brief.comparedOn === undefined ? [] : [pending.brief.comparedOn])];
            delete run.keptExample;
            if (action.decision === "answer") {
              if (!run.preparation?.disclosure.inputs.includes("answer-wish")) return conflict;
              if (action.answer !== undefined) run.wantedAnswer = action.answer;
              if (action.fix !== undefined) run.corrections = [...(run.corrections ?? []).filter(item => item !== action.fix), action.fix].slice(-5);
              run.keptExample = pending.brief.subject ?? pending.brief.example;
            } else if (action.decision === "wish") {
              // Typed words only leave with a consent that named them.
              if (!run.preparation?.disclosure.inputs.includes("example-wish")) return conflict;
              run.wantedExample = action.wish;
            } else delete run.wantedExample;
            // Naming a thing brings it back, even one that was turned down before.
            const wanted = run.wantedExample;
            run.rejectedExamples = [...new Set([...run.rejectedExamples ?? [], ...refused])].filter(item => wanted === undefined || !overlaps(item, wanted));
            for (const step of studioActiveSteps(run)) if (step.stage === "brief") step.invalidated = true;
            // A new generation gives the next brief its own step.
            run.generation = Math.max(run.generation, ...state.summaries.map(r => r.generation)) + 1;
          }
          run.status = "queued"; run.reason = null; delete run.blocker;
        } else if (action.kind === "edit") {
          // The creator's own words replace the exact version they read. The script
          // is written from the post, so both exist before either is corrected:
          // otherwise the next AI request would carry the creator's words.
          const post = studioLatestCandidate(run, "Post"), video = studioLatestCandidate(run, "Video");
          if (run.status === "stopped" || (run.topic.format !== "Post" && video === null) || (action.part === "paragraph" ? post : video)?.id !== action.candidateId ||
              run.scopeDigest !== state.scope.digest || studioCanonical(run.heads) !== studioCanonical(state.scope.heads) ||
              // A scene that shows footage has no drawing to correct.
              (action.part === "drawing" && studioFootageScenes(run).includes(action.index)) ||
              studioActiveSteps(run).some(step => step.billable && step.state === "running")) return conflict;
          const edited = studioEdited({ post, video, version: Math.max(0, ...run.candidates.map(item => item.version)) + 1 }, action);
          if (edited === null) return conflict;
          run.candidates.push(...edited);
          if (action.part !== "paragraph") {
            // Every AI stage is done once a script exists, so only local work is
            // left. The creator just asked for it, so an old consent does not stop it.
            const scene = NARRATION_BEATS[action.index]!;
            for (const step of studioActiveSteps(run)) {
              const redone = action.part === "drawing" ? step.stage === "visuals" : step.stage === "narration" || step.stage === "alignment";
              if (step.state !== "done" || step.stage === "render" || (step.scene === scene && redone)) step.invalidated = true;
            }
            if (action.part === "drawing") {
              const script = studioLatestCandidate(run, "Video");
              run.ownDrawings = { ...run.ownDrawings, [scene]: studioDigest(script?.output === "Video" && script.shape === 2 ? script.sceneGraphics?.[action.index] : null) };
            }
            run.consent = { ...run.consent, expiresAt: Math.max(run.consent.expiresAt, state.now + 3_600_000) };
            run.generation = Math.max(run.generation, ...state.summaries.map(r => r.generation)) + 1;
            run.status = "queued"; run.reason = null; delete run.blocker;
          }
        } else {
          // A durable stop or blocker recovers without a new preview; a run the
          // runner only projects as blocked (expired consent, changed inputs or an
          // offline worker) needs the freshly bound consent a preview produced.
          if (action.kind === "resume" && !renewal && !["stopped", "blocked"].includes(run.status)) return conflict;
          if (state.summaries.some(other => other.runId !== runId.toLowerCase() && other.status !== "stopped")) return conflict;
          const changed = run.scopeDigest !== state.scope.digest || studioCanonical(run.heads) !== studioCanonical(state.scope.heads);
          const uncertain = studioActiveSteps(run).some(s => s.billable && s.state === "running");
          if (renewal) {
            if (renewal.start.topicId !== topicId || renewal.start.expectedScopeDigest !== state.scope.digest ||
                studioCanonical(renewal.start.expectedHeads) !== studioCanonical(state.scope.heads) ||
                renewal.start.consent.expiresAt <= state.now || renewal.start.consent.expiresAt > state.now + 3_600_000) return conflict;
          } else if (action.kind === "revise" || changed || uncertain || run.consent.expiresAt <= state.now || run.status === "blocked") return conflict;
          // All late leases are fenced by generation. Complete unaffected steps retain their
          // keys and bytes; abandoned in-flight steps are retained but never replayed blindly.
          for (const step of studioActiveSteps(run)) {
            if (step.state !== "done" || (renewal && (changed || renewal.invalidate.some(i => i.stage === step.stage && (i.scene === undefined || i.scene === step.scene))))) step.invalidated = true;
          }
          if (renewal) {
            run.consent = renewal.start.consent; run.preparation = renewal.preparation;
            run.heads = renewal.start.expectedHeads; run.scopeDigest = state.scope.digest;
            run.savedTopic = topicInput(state.scope.topic);
            // The frozen preparation names what the run now produces, including
            // a run-local style change; the topic record keeps its own style.
            run.topic = topicInput(renewal.start.topic);
            if (renewal.pace) run.sceneSpeeds = { ...run.sceneSpeeds, [renewal.pace.scene]: renewal.pace.speed };
          }
          run.generation = Math.max(run.generation, ...state.summaries.map(r => r.generation)) + 1;
          run.status = "queued"; run.reason = null; delete run.blocker;
        }
        run.version++;
        state.touch(run);
        state.request = { requestId: action.requestId, payload, receipt: studioReceipt(run) };
        // The returned run matches a later read: invalidated steps lose their bytes here too.
        return studioLiveRun(structuredClone(run));
      });
    },
    async setStudioState(topicId, runId, expectedVersion, status, reason, blocker) {
      return transact(topicId, null, { runs: "meta", runId }, state => {
        const run = owned(state, runId);
        if (!run) return null;
        if (run.version !== expectedVersion || run.status === "stopped" || run.status === "blocked") return conflict;
        if (status === "review" && !live(run, state.scope, state.now)) return conflict;
        run.status = status; run.reason = reason; run.version++;
        if (blocker) run.blocker = structuredClone(blocker);
        state.touch(run);
        return structuredClone(run);
      });
    },
    async retryStudioStep(topicId, runId, key, leaseId, last) {
      return transact(topicId, null, { runs: "meta", runId }, state => {
        const run = owned(state, runId);
        const step = run?.steps.find(s => s.key === key);
        if (!run || !step || !leased(run, step, leaseId, state)) return false;
        // Billable work is released only when its outcome is certain: never sent, or
        // answered in full with something unusable. Every attempt counts against consent.
        step.state = "retry"; step.leaseExpiresAt = 0;
        if (step.attempts >= 3 || (last && studioCompletions(run) >= 8)) {
          run.status = "blocked"; run.reason = last?.reason ?? "Safe retry limit reached";
          if (last) run.blocker = structuredClone(last.blocker);
        }
        else run.status = "queued";
        run.version++;
        state.touch(run);
        return true;
      });
    },
    async readStudioScope(topicId) {
      if (!studioUuid(topicId)) return null;
      return transact(topicId.toLowerCase(), null, { runs: "none" }, state => structuredClone(state.scope));
    },
    async startRun(input) {
      if (!studioUuid(input.requestId) || (input.topicId !== null && !studioUuid(input.topicId))) return null;
      const normalized = structuredClone({ ...input, requestId: input.requestId.toLowerCase(),
        topicId: input.topicId?.toLowerCase() ?? null });
      return transact(normalized.topicId, normalized.requestId, { runs: "summaries" }, state => {
        const payload = studioCanonical(normalized);
        if (state.request) return state.request.payload === payload ? structuredClone(state.request.receipt) : conflict;
        if (normalized.topicId !== null && !state.scope) return null;
        if (normalized.consent.expiresAt <= state.now || normalized.consent.expiresAt > state.now + (normalized.auto ? 91 * 86_400_000 : 3_600_000) ||
            !normalized.consent.inputDigest || state.scope?.archived ||
            normalized.expectedScopeDigest !== (state.scope?.digest ?? null) ||
            state.summaries.some(run => run.status !== "stopped") ||
            studioCanonical(normalized.expectedHeads) !== studioCanonical(state.scope?.heads ?? { Post: null, Video: null }) ||
            (state.scope && studioCanonical(topicInput(state.scope.topic)) !== studioCanonical(topicInput(normalized.topic)))) return conflict;
        const topic = state.scope?.topic ?? { ...topicInput(normalized.topic), id: randomUUID(),
          ...(normalized.brandId === undefined ? {} : { brandId: normalized.brandId }) };
        if (!state.scope) state.newTopic = topic;
        const run: StudioRun = {
          topicId: topic.id, runId: randomUUID(), version: 1,
          generation: Math.max(0, ...state.summaries.map(run => run.generation)) + 1,
          status: "queued", reason: null, topic: topicInput(topic), heads: structuredClone(normalized.expectedHeads),
          scopeDigest: state.scope?.digest ?? studioDigest({ topic: topicInput(topic), sources: [], claims: [], snapshots: [] }),
          consent: structuredClone(normalized.consent), steps: [], candidates: [],
          ...(normalized.preparation ? { preparation: structuredClone(normalized.preparation) } : {}),
          ...(normalized.preparation?.turnedDown?.length ? { rejectedExamples: [...normalized.preparation.turnedDown] } : {}),
          ...(normalized.startKey ? { startKey: normalized.startKey } : {}),
          ...(normalized.auto ? { auto: { ...normalized.auto, inputDigest: normalized.consent.inputDigest } } : {}),
        };
        state.runs.push(run);
        state.touch(run);
        state.request = { requestId: normalized.requestId, payload, receipt: studioReceipt(run) };
        return structuredClone(run);
      });
    },
    async readRun(topicId, runId) {
      if (!studioUuid(topicId) || (runId !== undefined && !studioUuid(runId))) return null;
      return transact(topicId.toLowerCase(), null, runId === undefined ? { runs: "full" } : { runs: "full", runId }, state =>
        structuredClone(owned(state, runId) ?? null));
    },
    async readRunMeta(topicId, runId) {
      if (!studioUuid(topicId) || (runId !== undefined && !studioUuid(runId))) return null;
      return transact(topicId.toLowerCase(), null, runId === undefined ? { runs: "meta" } : { runs: "meta", runId }, state =>
        structuredClone(owned(state, runId) ?? null));
    },
    async readStudioBodies(topicId, runId, keys) {
      if (!studioUuid(topicId) || !studioUuid(runId) || keys.length === 0 || keys.length > 64) return [];
      return transact(topicId.toLowerCase(), null, { runs: "meta", runId, bodies: keys }, state => {
        if (!owned(state, runId)) return [];
        return keys.flatMap(key => {
          const body = state.stepBodies.get(key);
          return body === undefined ? [] : [{ key, inputs: body.inputs ?? null, result: body.result ?? null }];
        });
      });
    },
    async selectStudioVisuals(topicId, runId, selection, expected) {
      if (!studioUuid(topicId) || !studioUuid(runId)) return null;
      const frozen = structuredClone(selection);
      const prior = structuredClone(expected);
      return transact(topicId.toLowerCase(), null, { runs: "meta", runId }, state => {
        const run = owned(state, runId);
        if (!run) return null;
        if (!live(run, state.scope, state.now) || frozen.generation !== run.generation ||
            studioCanonical(run.visualSelection ?? null) !== studioCanonical(prior)) return conflict;
        // Only the run's own effective style may pin footage, and one binding
        // covers the five beats of a storyboard.
        if (frozen.style !== studioRunStyle(run) || frozen.beats.length !== NARRATION_BEATS.length) return conflict;
        if (studioSameVisuals(run.visualSelection, frozen)) return structuredClone(run);
        // A successful claim pins its asset too. Even a current planner cannot
        // change it underneath a running worker or a completed qualifying clip.
        if (studioActiveSteps(run).some(step => {
          if (step.stage !== "visuals" || !(step.state === "done" || (step.state === "running" && step.leaseExpiresAt > state.now))) return false;
          const index = NARRATION_BEATS.findIndex(beat => beat === step.scene);
          const assetId = step.visualBinding ? step.visualBinding.assetId : run.visualSelection?.beats[index];
          return frozen.beats[index] !== assetId;
        })) return conflict;
        run.visualSelection = frozen;
        run.version++;
        state.touch(run);
        return structuredClone(run);
      });
    },
    async rejectStudioVisual(topicId, runId, key, leaseId) {
      if (!studioUuid(topicId) || !studioUuid(runId)) return false;
      return transact(topicId.toLowerCase(), null, { runs: "meta", runId, bodies: [key] }, state => {
        const run = owned(state, runId);
        const step = run?.steps.find(item => item.key === key);
        if (!run || !step || step.stage !== "visuals" || !leased(run, step, leaseId, state)) return false;
        const binding = step.visualBinding ?? visualBinding(state.stepBodies.get(key)?.inputs ?? null);
        if (!binding || binding.assetId === null || step.scene === null ||
            run.visualSelection?.beats[NARRATION_BEATS.findIndex(beat => beat === step.scene)] !== binding.assetId) return false;
        run.visualRejections ??= [];
        if (!run.visualRejections.some(item => item.scene === step.scene && item.sceneDigest === binding.sceneDigest && item.assetId === binding.assetId)) {
          run.visualRejections.push({ scene: step.scene, sceneDigest: binding.sceneDigest, assetId: binding.assetId });
        }
        step.invalidated = true;
        run.status = "queued"; run.reason = null; delete run.blocker;
        run.version++;
        state.touch(run);
        return true;
      });
    },
    async retakeStudioScene(topicId, runId, key, leaseId, lineDigest, word) {
      if (!studioUuid(topicId) || !studioUuid(runId)) return false;
      return transact(topicId.toLowerCase(), null, { runs: "meta", runId }, state => {
        const run = owned(state, runId);
        const step = run?.steps.find(item => item.key === key);
        if (!run || !step || step.stage !== "alignment" || step.scene === null || !leased(run, step, leaseId, state)) return false;
        const scene = step.scene;
        // One retake of each kind, and nothing after the one for a misheard word.
        if (run.clearTakes?.some(take => take.scene === scene && take.lineDigest === lineDigest && (word === undefined || take.word !== undefined))) return false;
        run.clearTakes = [...run.clearTakes ?? [], { scene, lineDigest, ...(word === undefined ? {} : { word }) }];
        for (const item of studioActiveSteps(run)) {
          if (item.scene === scene && (item.stage === "narration" || item.stage === "alignment")) item.invalidated = true;
        }
        run.status = "queued"; run.reason = null; delete run.blocker;
        run.version++;
        state.touch(run);
        return true;
      });
    },
    async claimStep(topicId, runId, input) {
      if (!studioUuid(topicId) || !studioUuid(runId)) return null;
      const frozen = structuredClone(input);
      return transact(topicId.toLowerCase(), null, { runs: "meta", runId }, state => {
        const run = owned(state, runId);
        if (!run || run.status === "review" || !live(run, state.scope, state.now)) return null;
        // A plan built from another generation or consent never claims work.
        if (frozen.generation !== run.generation || frozen.consentDigest !== run.consent.inputDigest) return null;
        if ((frozen.stage === "post" || frozen.stage === "storyboard") && studioPendingExample(run)) return null;
        const binding = frozen.stage === "visuals" ? visualBinding(frozen.inputs) : undefined;
        if (frozen.stage === "visuals") {
          const selection = run.visualSelection;
          const index = NARRATION_BEATS.findIndex(beat => beat === frozen.scene);
          if (!binding || !selection || selection.generation !== run.generation || selection.style !== studioRunStyle(run) || index < 0 ||
              binding.assetId !== selection.beats[index] ||
              run.visualRejections?.some(item => item.scene === frozen.scene && item.sceneDigest === binding.sceneDigest && item.assetId === binding.assetId)) return null;
        }
        const key = studioDigest([run.runId, frozen.stage, frozen.scene, frozen.inputDigest]);
        const active = studioActiveSteps(run);
        let step = active.find(item => item.key === key);
        if (step?.state === "done" || (step && step.leaseExpiresAt > state.now)) return null;
        // A timeout may have incurred a charge. Block the whole run, not just that key.
        if (active.some(s => s.state === "running" && s.leaseExpiresAt <= state.now && s.billable)) {
          run.status = "blocked"; run.reason = "An AI request was interrupted and may have been billed; renew consent"; run.version++;
          state.touch(run);
          return null;
        }
        if (step && step.attempts >= 3) {
          run.status = "blocked"; run.reason = "Safe retry limit reached"; run.version++;
          state.touch(run);
          return null;
        }
        const inputsDigest = studioStepInputsDigest(frozen);
        if (step && inputsDigest !== step.inputsDigest) return null;
        if (active.some(item => item.state === "running" && item.leaseExpiresAt > state.now)) return null;
        if (frozen.dependencies.some(dependency => !active.some(item => item.key === dependency && item.state === "done"))) return null;
        if (frozen.billable && studioCompletions(run) >= 8) {
          run.status = "blocked"; run.reason = "Completion budget exhausted; renew consent"; run.version++;
          state.touch(run);
          return null;
        }
        if (!step) {
          step = { stage: frozen.stage, scene: frozen.scene, inputDigest: frozen.inputDigest, dependencies: frozen.dependencies,
            inputs: frozen.inputs, billable: frozen.billable, inputsDigest, key, consentDigest: run.consent.inputDigest,
            ...(binding ? { visualBinding: binding } : {}),
            generation: run.generation, state: "running", jobId: randomUUID(), attempts: 0, leaseId: "", leaseExpiresAt: 0,
            outputDigest: null, result: null };
          run.steps.push(step);
          state.writeBody(run.runId, key, { inputs: frozen.inputs });
          // Indexed so a worker lease lookup never scans every schedulable run.
          state.indexJob(run.runId, key, step.jobId);
        }
        step.attempts++; step.state = "running";
        step.leaseId = randomUUID(); step.leaseExpiresAt = state.now + STUDIO_LEASE_MS;
        run.status = "running"; run.version++;
        state.touch(run);
        return structuredClone(step);
      });
    },
    async renewStep(topicId, runId, key, leaseId) {
      if (!studioUuid(topicId) || !studioUuid(runId)) return false;
      return transact(topicId.toLowerCase(), null, { runs: "meta", runId }, state => {
        const run = owned(state, runId);
        const step = run?.steps.find(item => item.key === key);
        if (!run || !leased(run, step, leaseId, state) || !step) return false;
        step.leaseExpiresAt = state.now + STUDIO_LEASE_MS;
        state.touch(run);
        return true;
      });
    },
    async finishStep(topicId, runId, key, finish) {
      if (!studioUuid(topicId) || !studioUuid(runId)) return null;
      const frozen = structuredClone(finish);
      return transact(topicId.toLowerCase(), null, { runs: "meta", runId }, state => {
        const run = owned(state, runId);
        if (!run) return null;
        const step = run.steps.find(item => item.key === key);
        if (!leased(run, step, frozen.leaseId, state) || !step || frozen.generation !== run.generation ||
            frozen.inputDigest !== step.inputDigest || !frozen.outputDigest) return conflict;
        const candidate = frozen.candidate;
        if (candidate && (candidate.runId !== run.runId || candidate.inputDigest !== step.inputDigest ||
            candidate.dependencies.some(dep => dep !== key && !studioActiveSteps(run).some(s => s.key === dep && s.state === "done")) ||
            run.candidates.some(c => c.id === candidate.id || (c.output === candidate.output && c.version >= candidate.version)))) return conflict;
        step.state = "done"; step.outputDigest = frozen.outputDigest; step.result = frozen.result;
        state.writeBody(run.runId, key, { result: frozen.result });
        if (candidate) run.candidates.push(candidate);
        run.version++;
        state.touch(run);
        return structuredClone(run);
      });
    },
    async stopRun(topicId, runId, expectedVersion) {
      if (!studioUuid(topicId) || !studioUuid(runId)) return null;
      return transact(topicId.toLowerCase(), null, { runs: "meta", runId }, state => {
        const run = owned(state, runId);
        if (!run) return null;
        if (run.version !== expectedVersion || run.status === "stopped") return conflict;
        run.status = "stopped"; run.reason = "Stopped by creator"; run.version++;
        state.touch(run);
        return structuredClone(run);
      });
    },
  };
}
