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
export interface StudioStep extends StudioStepInput {
  /** Historical steps remain immutable except for this invalidation marker. */
  invalidated?: boolean;
  consentDigest?: string;
  key: string;
  generation: number;
  state: "running" | "done" | "retry";
  jobId: string;
  attempts: number;
  leaseId: string;
  leaseExpiresAt: number;
  outputDigest: string | null;
  result: StudioJson;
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
  (s.consentDigest === undefined || s.consentDigest === run.consent.inputDigest)).reduce((n, s) => n + s.attempts, 0);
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
  applyStudioAction(input: StudioActionInput): Promise<StudioResult>;
  listStudioRuns(): Promise<{ topicId: string; runId: string }[]>;
  setStudioState(topicId: string, runId: string, expectedVersion: number, status: "blocked" | "review", reason: string | null, blocker?: StudioRun["blocker"]): Promise<StudioResult>;
  retryStudioStep(topicId: string, runId: string, key: string, leaseId: string): Promise<boolean>;
  readStudioScope(topicId: string): Promise<StudioScope | null>;
  startRun(input: StudioStartInput): Promise<StudioResult>;
  readRun(topicId: string, runId?: string): Promise<StudioRun | null>;
  claimStep(topicId: string, runId: string, input: StudioStepInput): Promise<StudioStep | null>;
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
export interface StudioTransaction {
  scope: StudioScope | null;
  runs: StudioRun[];
  request: StudioRequest | null;
  newTopic: Topic | null;
  now: number;
}
/** Callback is synchronous: no external work or dispatch inside a storage transaction. */
export type StudioTransact = <T>(topicId: string | null, requestId: string | null,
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
const owned = (state: StudioTransaction, runId?: string) => state.scope === null ? undefined :
  runId === undefined ? state.runs.toSorted((a, b) => a.generation - b.generation).at(-1) : state.runs.find(run => run.runId === runId.toLowerCase());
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
      return transact(run.topicId, requestId, state => {
        const current = owned(state, run.runId);
        if (!current) return null;
        if (state.request || current.version + 1 !== run.version) return conflict;
        state.runs[state.runs.indexOf(current)] = structuredClone(run);
        state.request = { requestId, payload, receipt: structuredClone(run) };
        return structuredClone(run);
      });
    },
    async readStudioAction(topicId, runId, requestId, payload) {
      return transact(topicId, requestId, state => {
        if (!owned(state, runId)) return null;
        if (!state.request) return null;
        return state.request.payload === payload && state.request.receipt.topicId === topicId && state.request.receipt.runId === runId ? structuredClone(state.request.receipt) : conflict;
      });
    },
    async applyStudioAction(input) {
      const { topicId, runId, action, payload, renewal } = structuredClone(input);
      return transact(topicId, action.requestId, state => {
        const run = owned(state, runId);
        if (!run) return null;
        if (state.request) return state.request.payload === payload && state.request.receipt.topicId === topicId && state.request.receipt.runId === runId ? structuredClone(state.request.receipt) : conflict;
        if (run.version !== action.expectedVersion || !state.scope || state.scope.archived) return conflict;
        if (action.kind === "stop") {
          if (run.status === "stopped") return conflict;
          run.status = "stopped"; run.reason = "Stopped by creator";
        } else {
          if (action.kind === "resume" && !["stopped", "blocked"].includes(run.status)) return conflict;
          if (state.runs.some(other => other.runId !== runId && other.status !== "stopped")) return conflict;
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
            run.heads = renewal.start.expectedHeads; run.scopeDigest = state.scope.digest; run.topic = topicInput(state.scope.topic);
            if (renewal.pace) run.sceneSpeeds = { ...run.sceneSpeeds, [renewal.pace.scene]: renewal.pace.speed };
          }
          run.generation = Math.max(...state.runs.map(r => r.generation)) + 1;
          run.status = "queued"; run.reason = null; delete run.blocker;
        }
        run.version++;
        state.request = { requestId: action.requestId, payload, receipt: structuredClone(run) };
        return structuredClone(run);
      });
    },
    async setStudioState(topicId, runId, expectedVersion, status, reason, blocker) {
      return transact(topicId, null, state => {
        const run = owned(state, runId);
        if (!run) return null;
        if (run.version !== expectedVersion || run.status === "stopped" || run.status === "blocked") return conflict;
        if (status === "review" && !live(run, state.scope, state.now)) return conflict;
        run.status = status; run.reason = reason; run.version++;
        if (blocker) run.blocker = structuredClone(blocker);
        return structuredClone(run);
      });
    },
    async retryStudioStep(topicId, runId, key, leaseId) {
      return transact(topicId, null, state => {
        const run = owned(state, runId);
        const step = run?.steps.find(s => s.key === key);
        if (!run || !step || !leased(run, step, leaseId, state)) return false;
        // Only a positively identified safe pre-dispatch failure may release billable work.
        step.state = "retry"; step.leaseExpiresAt = 0;
        if (step.attempts >= 3) { run.status = "blocked"; run.reason = "Safe retry limit reached"; }
        else run.status = "queued";
        run.version++;
        return true;
      });
    },
    async readStudioScope(topicId) {
      if (!studioUuid(topicId)) return null;
      return transact(topicId.toLowerCase(), null, state => structuredClone(state.scope));
    },
    async startRun(input) {
      if (!studioUuid(input.requestId) || (input.topicId !== null && !studioUuid(input.topicId))) return null;
      const normalized = structuredClone({ ...input, requestId: input.requestId.toLowerCase(),
        topicId: input.topicId?.toLowerCase() ?? null });
      return transact(normalized.topicId, normalized.requestId, state => {
        const payload = studioCanonical(normalized);
        if (state.request) return state.request.payload === payload ? structuredClone(state.request.receipt) : conflict;
        if (normalized.topicId !== null && !state.scope) return null;
        if (normalized.consent.expiresAt <= state.now || normalized.consent.expiresAt > state.now + 3_600_000 ||
            !normalized.consent.inputDigest || state.scope?.archived ||
            normalized.expectedScopeDigest !== (state.scope?.digest ?? null) ||
            state.runs.some(run => run.status !== "stopped") ||
            studioCanonical(normalized.expectedHeads) !== studioCanonical(state.scope?.heads ?? { Post: null, Video: null }) ||
            (state.scope && studioCanonical(topicInput(state.scope.topic)) !== studioCanonical(topicInput(normalized.topic)))) return conflict;
        const topic = state.scope?.topic ?? { ...topicInput(normalized.topic), id: randomUUID() };
        if (!state.scope) state.newTopic = topic;
        const run: StudioRun = {
          topicId: topic.id, runId: randomUUID(), version: 1,
          generation: Math.max(0, ...state.runs.map(run => run.generation)) + 1,
          status: "queued", reason: null, topic: topicInput(topic), heads: structuredClone(normalized.expectedHeads),
          scopeDigest: state.scope?.digest ?? studioDigest({ topic: topicInput(topic), sources: [], claims: [], snapshots: [] }),
          consent: structuredClone(normalized.consent), steps: [], candidates: [],
          ...(normalized.preparation ? { preparation: structuredClone(normalized.preparation) } : {}),
        };
        state.runs.push(run);
        state.request = { requestId: normalized.requestId, payload, receipt: structuredClone(run) };
        return structuredClone(run);
      });
    },
    async readRun(topicId, runId) {
      if (!studioUuid(topicId) || (runId !== undefined && !studioUuid(runId))) return null;
      return transact(topicId.toLowerCase(), null, state => structuredClone(owned(state, runId) ?? null));
    },
    async claimStep(topicId, runId, input) {
      if (!studioUuid(topicId) || !studioUuid(runId)) return null;
      const frozen = structuredClone(input);
      return transact(topicId.toLowerCase(), null, state => {
        const run = owned(state, runId);
        if (!run || run.status === "review" || !live(run, state.scope, state.now)) return null;
        const key = studioDigest([run.runId, frozen.stage, frozen.scene, frozen.inputDigest]);
        const active = studioActiveSteps(run);
        let step = active.find(step => step.key === key);
        if (step?.state === "done" || (step && step.leaseExpiresAt > state.now)) return null;
        // A timeout may have incurred a charge. Block the whole run, not just that key.
        if (active.some(s => s.state === "running" && s.leaseExpiresAt <= state.now && s.billable)) {
          run.status = "blocked"; run.reason = "Uncertain billable result; renew consent"; run.version++;
          return null;
        }
        if (step && step.attempts >= 3) {
          run.status = "blocked"; run.reason = "Safe retry limit reached"; run.version++;
          return null;
        }
        if (step && (studioCanonical(frozen) !== studioCanonical({
          stage: step.stage, scene: step.scene, inputDigest: step.inputDigest,
          dependencies: step.dependencies, inputs: step.inputs, billable: step.billable,
        }))) return null;
        if (active.some(item => item.state === "running" && item.leaseExpiresAt > state.now)) return null;
        if (frozen.dependencies.some(key => !active.some(item => item.key === key && item.state === "done"))) return null;
        if (frozen.billable && studioCompletions(run) >= 8) {
          run.status = "blocked"; run.reason = "Completion budget exhausted; renew consent"; run.version++;
          return null;
        }
        if (!step) {
          step = { ...frozen, key, consentDigest: run.consent.inputDigest, generation: run.generation, state: "running", jobId: randomUUID(), attempts: 0,
            leaseId: "", leaseExpiresAt: 0, outputDigest: null, result: null };
          run.steps.push(step);
        }
        step.attempts++; step.state = "running";
        step.leaseId = randomUUID(); step.leaseExpiresAt = state.now + STUDIO_LEASE_MS;
        run.status = "running"; run.version++;
        return structuredClone(step);
      });
    },
    async renewStep(topicId, runId, key, leaseId) {
      if (!studioUuid(topicId) || !studioUuid(runId)) return false;
      return transact(topicId.toLowerCase(), null, state => {
        const run = owned(state, runId);
        const step = run?.steps.find(step => step.key === key);
        if (!run || !leased(run, step, leaseId, state) || !step) return false;
        step.leaseExpiresAt = state.now + STUDIO_LEASE_MS;
        return true;
      });
    },
    async finishStep(topicId, runId, key, finish) {
      if (!studioUuid(topicId) || !studioUuid(runId)) return null;
      const frozen = structuredClone(finish);
      return transact(topicId.toLowerCase(), null, state => {
        const run = owned(state, runId);
        if (!run) return null;
        const step = run.steps.find(step => step.key === key);
        if (!leased(run, step, frozen.leaseId, state) || !step || frozen.generation !== run.generation ||
            frozen.inputDigest !== step.inputDigest || !frozen.outputDigest) return conflict;
        const candidate = frozen.candidate;
        if (candidate && (candidate.runId !== run.runId || candidate.inputDigest !== step.inputDigest ||
            candidate.dependencies.some(dep => dep !== key && !studioActiveSteps(run).some(s => s.key === dep && s.state === "done")) ||
            run.candidates.some(c => c.id === candidate.id || (c.output === candidate.output && c.version >= candidate.version)))) return conflict;
        step.state = "done"; step.outputDigest = frozen.outputDigest; step.result = frozen.result;
        if (candidate) run.candidates.push(candidate);
        run.version++;
        return structuredClone(run);
      });
    },
    async stopRun(topicId, runId, expectedVersion) {
      if (!studioUuid(topicId) || !studioUuid(runId)) return null;
      return transact(topicId.toLowerCase(), null, state => {
        const run = owned(state, runId);
        if (!run) return null;
        if (run.version !== expectedVersion || run.status === "stopped") return conflict;
        run.status = "stopped"; run.reason = "Stopped by creator"; run.version++;
        return structuredClone(run);
      });
    },
  };
}
