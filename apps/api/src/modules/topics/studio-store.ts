import { createHash, randomUUID } from "node:crypto";
import type {
  Claim, ResearchSource, StudioCandidate, StudioCitation, StudioNextAction, StudioPrepare, StudioResumeAction, StudioReviseAction, StudioStageKey, StudioStopAction, Topic, TopicInput,
} from "@veyra/contracts";
import type { StoredRevision, StoredSnapshot } from "./brief-view";

/** Private persistence types, not browser DTOs. Only preparation may admit consent. */
export type StudioJson = null | boolean | number | string | StudioJson[] | { [key: string]: StudioJson };
export type StudioHeads = { Post: string | null; Video: string | null };
export interface StudioStartInput {
  requestId: string;
  topicId: string | null;
  topic: TopicInput;
  expectedHeads: StudioHeads;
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
export interface StudioStep extends StudioStepInput {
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
  consent: StudioStartInput["consent"];
  steps: StudioStep[];
  /** Append-only versions, never the official output histories. */
  candidates: StudioCandidate[];
  sceneSpeeds?: Record<string, number>;
  /** Canonical browser wire submission of the first start; internal replay key. */
  startKey?: string;
}
export interface StudioInvalidation { stage: StudioStageKey; scene?: string }
export interface StudioActionInput {
  topicId: string;
  runId: string;
  payload: string;
  action: StudioStopAction | StudioResumeAction | StudioReviseAction;
  renewal?: {
    start: StudioStartInput;
    preparation: StudioPrepare;
    invalidate: StudioInvalidation[];
    pace?: { scene: string; speed: number };
  };
}
/** Historical bytes stay available privately; scheduling and review use only live dependencies. */
export const studioActiveSteps = (run: StudioRun): StudioStep[] => run.steps.filter(s => !s.invalidated);
export const studioCompletions = (run: StudioRun): number => run.steps.filter(s => s.billable &&
  s.consentDigest === run.consent.inputDigest).reduce((n, s) => n + s.attempts, 0);
export const studioLatestCandidate = (run: StudioRun, output: StudioCandidate["output"]): StudioCandidate | null =>
  run.candidates.findLast(c => c.output === output && !c.dependencies.some(key => run.steps.some(s => s.key === key && s.invalidated))) ?? null;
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
  retryStudioStep(topicId: string, runId: string, key: string, leaseId: string): Promise<boolean>;
  readStudioScope(topicId: string): Promise<StudioScope | null>;
  startRun(input: StudioStartInput): Promise<StudioResult>;
  readRun(topicId: string, runId?: string): Promise<StudioRun | null>;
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
}
/** What one transaction needs to read, so leases never load stored media. */
export type StudioLoad =
  | { runs: "none" }
  | { runs: "summaries" }
  | { runs: "meta"; runId?: string }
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
/** Reattaches stored bodies to a metadata aggregate; completed results never change. */
export function studioHydrateRun(meta: StudioRun, bodies: Map<string, StudioStepBody>): StudioRun {
  return { ...meta, steps: meta.steps.map(step => {
    const body = bodies.get(step.key);
    if (!body) return step;
    return { ...step, inputs: body.inputs ?? null, result: step.state === "done" ? body.result ?? null : null };
  }) };
}
/** Replay receipts keep scheduling metadata only; bodies stay in one place. */
export const studioReceipt = (run: StudioRun): StudioRun => studioStepMeta(run);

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
        return structuredClone(run);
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
    async retryStudioStep(topicId, runId, key, leaseId) {
      return transact(topicId, null, { runs: "meta", runId }, state => {
        const run = owned(state, runId);
        const step = run?.steps.find(s => s.key === key);
        if (!run || !step || !leased(run, step, leaseId, state)) return false;
        // Only a positively identified safe pre-dispatch failure may release billable work.
        step.state = "retry"; step.leaseExpiresAt = 0;
        if (step.attempts >= 3) { run.status = "blocked"; run.reason = "Safe retry limit reached"; }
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
        if (normalized.consent.expiresAt <= state.now || normalized.consent.expiresAt > state.now + 3_600_000 ||
            !normalized.consent.inputDigest || state.scope?.archived ||
            normalized.expectedScopeDigest !== (state.scope?.digest ?? null) ||
            state.summaries.some(run => run.status !== "stopped") ||
            studioCanonical(normalized.expectedHeads) !== studioCanonical(state.scope?.heads ?? { Post: null, Video: null }) ||
            (state.scope && studioCanonical(topicInput(state.scope.topic)) !== studioCanonical(topicInput(normalized.topic)))) return conflict;
        const topic = state.scope?.topic ?? { ...topicInput(normalized.topic), id: randomUUID() };
        if (!state.scope) state.newTopic = topic;
        const run: StudioRun = {
          topicId: topic.id, runId: randomUUID(), version: 1,
          generation: Math.max(0, ...state.summaries.map(run => run.generation)) + 1,
          status: "queued", reason: null, topic: topicInput(topic), heads: structuredClone(normalized.expectedHeads),
          scopeDigest: state.scope?.digest ?? studioDigest({ topic: topicInput(topic), sources: [], claims: [], snapshots: [] }),
          consent: structuredClone(normalized.consent), steps: [], candidates: [],
          ...(normalized.preparation ? { preparation: structuredClone(normalized.preparation) } : {}),
          ...(normalized.startKey ? { startKey: normalized.startKey } : {}),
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
    async claimStep(topicId, runId, input) {
      if (!studioUuid(topicId) || !studioUuid(runId)) return null;
      const frozen = structuredClone(input);
      return transact(topicId.toLowerCase(), null, { runs: "meta", runId }, state => {
        const run = owned(state, runId);
        if (!run || run.status === "review" || !live(run, state.scope, state.now)) return null;
        // A plan built from another generation or consent never claims work.
        if (frozen.generation !== run.generation || frozen.consentDigest !== run.consent.inputDigest) return null;
        const key = studioDigest([run.runId, frozen.stage, frozen.scene, frozen.inputDigest]);
        const active = studioActiveSteps(run);
        let step = active.find(item => item.key === key);
        if (step?.state === "done" || (step && step.leaseExpiresAt > state.now)) return null;
        // A timeout may have incurred a charge. Block the whole run, not just that key.
        if (active.some(s => s.state === "running" && s.leaseExpiresAt <= state.now && s.billable)) {
          run.status = "blocked"; run.reason = "Uncertain billable result; renew consent"; run.version++;
          state.touch(run);
          return null;
        }
        if (step && step.attempts >= 3) {
          run.status = "blocked"; run.reason = "Safe retry limit reached"; run.version++;
          state.touch(run);
          return null;
        }
        const inputsDigest = studioDigest({ stage: frozen.stage, scene: frozen.scene, inputDigest: frozen.inputDigest,
          dependencies: frozen.dependencies, inputs: frozen.inputs, billable: frozen.billable });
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
            generation: run.generation, state: "running", jobId: randomUUID(), attempts: 0, leaseId: "", leaseExpiresAt: 0,
            outputDigest: null, result: null };
          run.steps.push(step);
          state.writeBody(run.runId, key, { inputs: frozen.inputs });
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
