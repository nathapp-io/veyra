import type {
  FinishTake,
  NarrationBeat,
  NarrationTake,
  NarrationView,
  QueueTake,
  Result,
  SelectTake,
  TakeClaim,
} from "./index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

// AC-1 — QueueTake accepts the queue literal for each of the five beats.
const hookQueue: QueueTake = { id: "J", beat: "Hook", line: "Try this.", voice: "River", seed: 42 };
const setupQueue: QueueTake = { id: "J", beat: "Setup", line: "Try this.", voice: "Cedar", seed: 0 };
const changeQueue: QueueTake = { id: "J", beat: "Change", line: "Try this.", voice: "A3", seed: 2147483647 };
const resultQueue: QueueTake = { id: "J", beat: "Result", line: "Try this.", voice: "Cedar", seed: 42 };
const takeawayQueue: QueueTake = { id: "J", beat: "Takeaway", line: "Try this.", voice: "River", seed: 42 };
const beats: Expect<Equal<NarrationBeat, "Hook" | "Setup" | "Change" | "Result" | "Takeaway">> = true;
const fullScript: QueueTake = { ...hookQueue, beat: "Continuous", voice: "C3", speed: 80 };
void fullScript;
const queueKeys: Expect<Equal<keyof QueueTake, "id" | "beat" | "line" | "voice" | "speed" | "seed">> = true;

// AC-2 — QueueTake rejects a voice outside the seven presets.
// @ts-expect-error Unknown voice.
const unknownVoice: QueueTake = { id: "J", beat: "Hook", line: "Try this.", voice: "Sage", seed: 42 };
// @ts-expect-error Voice names are case sensitive.
const lowercaseVoice: QueueTake = { id: "J", beat: "Hook", line: "Try this.", voice: "river", seed: 42 };

// AC-3 — QueueTake rejects an Audio beat.
// @ts-expect-error Audio is a media slot, not a narration beat.
const audioBeat: QueueTake = { id: "J", beat: "Audio", line: "Try this.", voice: "River", seed: 42 };

// AC-4 — NarrationTake accepts exactly the queued, running, interrupted, ready or failed states.
const queuedTake: NarrationTake = {
  id: "J",
  revisionId: "R",
  beat: "Hook",
  voice: "River",
  seed: 42,
  state: "queued",
};
const runningTake: NarrationTake = { ...queuedTake, state: "running" };
const interruptedTake: NarrationTake = { ...queuedTake, state: "interrupted" };
const readyTake: NarrationTake = { ...queuedTake, state: "ready" };
const failedTake: NarrationTake = { ...queuedTake, state: "failed" };
const takeStates: Expect<
  Equal<NarrationTake["state"], "queued" | "running" | "interrupted" | "ready" | "failed">
> = true;
// @ts-expect-error Cancelled is not a narration state.
const cancelledTake: NarrationTake = { ...queuedTake, state: "cancelled" };

// AC-5 — NarrationTake rejects a public literal containing a lease.
// @ts-expect-error Lease is private to TakeClaim.
const publicTakeWithLease: NarrationTake = { ...readyTake, lease: "L" };
const takeKeys: Expect<
  Equal<keyof NarrationTake, "id" | "revisionId" | "beat" | "voice" | "speed" | "seed" | "state">
> = true;

// AC-6 — the example view fits the Result envelope under ret 0.
const view: NarrationView = {
  takes: [readyTake],
  selected: { Hook: "J", Setup: null, Change: null, Result: null, Takeaway: null },
};
const viewResult: Result<NarrationView> = { ret: 0, data: view };

// AC-7 — the selection map must name every beat.
const missingTakeawayView: NarrationView = {
  takes: [readyTake],
  // @ts-expect-error Takeaway is a required selection key.
  selected: { Hook: "J", Setup: null, Change: null, Result: null },
};
const missingHookView: NarrationView = {
  takes: [readyTake],
  // @ts-expect-error Hook is a required selection key.
  selected: { Setup: null, Change: null, Result: null, Takeaway: null },
};
const extraSelectionView: NarrationView = {
  takes: [readyTake],
  // @ts-expect-error Intro is not a narration beat.
  selected: { Hook: "J", Setup: null, Change: null, Result: null, Takeaway: null, Intro: null },
};

// AC-8 — SelectTake accepts expected as a UUID string or null.
const firstSelection: SelectTake = { beat: "Hook", takeId: "J", expected: null };
const switchSelection: SelectTake = { beat: "Setup", takeId: "K", expected: "J" };
const selectKeys: Expect<Equal<keyof SelectTake, "beat" | "takeId" | "expected">> = true;
// @ts-expect-error expected is required, even when nothing is selected yet.
const selectionWithoutExpected: SelectTake = { beat: "Hook", takeId: "J" };
// @ts-expect-error expected is a take id or null, not a number.
const numericExpected: SelectTake = { beat: "Hook", takeId: "J", expected: 1 };

// AC-9 — TakeClaim accepts the version 1 example.
const claim: TakeClaim = {
  version: 1,
  id: "J",
  lease: "L",
  line: "Try this.",
  voice: "River",
  seed: 42,
};
const claimResult: Result<TakeClaim | null> = { ret: 0, data: claim };
const idleClaimResult: Result<TakeClaim | null> = { ret: 0, data: null };
const claimKeys: Expect<
  Equal<keyof TakeClaim, "version" | "id" | "lease" | "line" | "voice" | "speed" | "seed">
> = true;

// AC-10 — TakeClaim rejects version 2.
// @ts-expect-error TakeClaim version is fixed at 1.
const unsupportedClaim: TakeClaim = { ...claim, version: 2 };

// AC-11 — FinishTake accepts audio as a base64 string or null.
const finishTake: FinishTake = { lease: "L", audio: "ZkxBQw==" };
const failureFinish: FinishTake = { lease: "L", audio: null };
const finishKeys: Expect<Equal<keyof FinishTake, "lease" | "audio">> = true;
// @ts-expect-error audio is required, with null meaning a failed take.
const finishWithoutAudio: FinishTake = { lease: "L" };
// @ts-expect-error audio is base64 text, not raw bytes.
const finishWithBytes: FinishTake = { lease: "L", audio: new Uint8Array([1]) };

void [
  hookQueue,
  setupQueue,
  changeQueue,
  resultQueue,
  takeawayQueue,
  beats,
  queueKeys,
  unknownVoice,
  lowercaseVoice,
  audioBeat,
  queuedTake,
  runningTake,
  interruptedTake,
  readyTake,
  failedTake,
  takeStates,
  cancelledTake,
  publicTakeWithLease,
  takeKeys,
  view,
  viewResult,
  missingTakeawayView,
  missingHookView,
  extraSelectionView,
  firstSelection,
  switchSelection,
  selectKeys,
  selectionWithoutExpected,
  numericExpected,
  claim,
  claimResult,
  idleClaimResult,
  claimKeys,
  unsupportedClaim,
  finishTake,
  failureFinish,
  finishKeys,
  finishWithoutAudio,
  finishWithBytes,
];
