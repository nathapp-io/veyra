import type {
  PreviewClaim,
  PreviewFinish,
  PreviewJob,
  PreviewSoundtrack,
  PreviewView,
  QueuePreview,
  Result,
} from "./index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

/** The five ordered visual slots shared by every positive fixture below. */
const visuals: QueuePreview["visuals"] = ["A", "B", "C", "D", "E"];

// AC-1 — QueuePreview accepts exactly five ordered nullable visual IDs.
const wavQueue: QueuePreview = {
  requestId: "Q",
  visuals: ["A", "B", "C", "D", "E"],
  soundtrack: { kind: "wav", assetId: "W" },
};
// Simple may leave any slot empty while keeping the Hook through Takeaway order.
const silentQueue: QueuePreview = {
  requestId: "Q",
  visuals: [null, "B", null, "D", null],
  soundtrack: { kind: "silent" },
};
const queueKeys: Expect<Equal<keyof QueuePreview, "requestId" | "visuals" | "soundtrack">> = true;
const visualSlots: Expect<Equal<QueuePreview["visuals"]["length"], 5>> = true;
const visualSlot: Expect<Equal<QueuePreview["visuals"][number], string | null>> = true;
const numericVisual: QueuePreview = {
  requestId: "Q",
  // @ts-expect-error A visual slot is a UUID string or null, never a number.
  visuals: ["A", 1, "C", "D", "E"],
  soundtrack: { kind: "silent" },
};
const sixVisuals: QueuePreview = {
  requestId: "Q",
  // @ts-expect-error The visuals tuple is fixed at five slots.
  visuals: ["A", "B", "C", "D", "E", "F"],
  soundtrack: { kind: "silent" },
};

// AC-2 — QueuePreview rejects a four-element tuple.
const fourVisuals: QueuePreview = {
  requestId: "Q",
  // @ts-expect-error Four visual IDs leave the Takeaway beat unstated.
  visuals: ["A", "B", "C", "D"],
  soundtrack: { kind: "silent" },
};

// AC-3 — PreviewSoundtrack accepts explicit silent mode.
const silent: PreviewSoundtrack = { kind: "silent" };
const silentKeys: Expect<Equal<keyof Extract<PreviewSoundtrack, { kind: "silent" }>, "kind">> = true;
const silentWithAsset: PreviewSoundtrack = {
  kind: "silent",
  // @ts-expect-error Silent mode carries no asset.
  assetId: "W",
};
// @ts-expect-error Silent mode must be stated; there is no implicit default.
const missingSoundtrack: QueuePreview = { requestId: "Q", visuals };
// @ts-expect-error Only silent, wav and narration soundtracks exist.
const unknownSoundtrack: PreviewSoundtrack = { kind: "music" };

// AC-4 — PreviewSoundtrack requires an asset ID for WAV.
const wav: PreviewSoundtrack = { kind: "wav", assetId: "W" };
const wavKeys: Expect<Equal<keyof Extract<PreviewSoundtrack, { kind: "wav" }>, "kind" | "assetId">> =
  true;
// @ts-expect-error A WAV soundtrack names its uploaded asset.
const wavWithoutAsset: PreviewSoundtrack = { kind: "wav" };
const wavWithNullAsset: PreviewSoundtrack = {
  kind: "wav",
  // @ts-expect-error The WAV asset id is a UUID string, not null.
  assetId: null,
};

// AC-5 — PreviewSoundtrack rejects narration with fewer than five take IDs.
const narration: PreviewSoundtrack = { kind: "narration", takeIds: ["F", "G", "H", "I", "K"] };
const narrationKeys: Expect<
  Equal<keyof Extract<PreviewSoundtrack, { kind: "narration" }>, "kind" | "takeIds">
> = true;
const narrationSlots: Expect<
  Equal<Extract<PreviewSoundtrack, { kind: "narration" }>["takeIds"]["length"], 5>
> = true;
const fourTakes: PreviewSoundtrack = {
  kind: "narration",
  // @ts-expect-error Narration needs one ready take per beat, Hook through Takeaway.
  takeIds: ["F", "G", "H", "I"],
};
const nullTake: PreviewSoundtrack = {
  kind: "narration",
  // @ts-expect-error A narration slot cannot be empty; every beat must speak.
  takeIds: ["F", "G", "H", "I", null],
};
const narrationWithAsset: PreviewSoundtrack = {
  kind: "narration",
  takeIds: ["F", "G", "H", "I", "K"],
  // @ts-expect-error A narration soundtrack carries take ids only.
  assetId: "W",
};

/** The public keys every preview job carries, without its state. */
const jobFields = { id: "J", topicId: "T", revisionId: "R", visuals, soundtrack: silent };

// AC-6 — PreviewJob rejects a failed state without an error code.
const queuedJob: PreviewJob = { ...jobFields, state: "queued", error: null };
const runningJob: PreviewJob = { ...jobFields, state: "running", error: null };
const interruptedJob: PreviewJob = { ...jobFields, state: "interrupted", error: null };
const readyJob: PreviewJob = { ...jobFields, state: "ready", error: null };
const failedJob: PreviewJob = { ...jobFields, state: "failed", error: "media" };
const jobStates: Expect<
  Equal<PreviewJob["state"], "queued" | "running" | "interrupted" | "ready" | "failed">
> = true;
const jobKeys: Expect<
  Equal<
    keyof PreviewJob,
    "id" | "topicId" | "revisionId" | "visuals" | "soundtrack" | "state" | "error"
  >
> = true;
const failedFields = { ...jobFields, state: "failed" } as const;
// @ts-expect-error A failed job states which failure it hit.
const failedWithoutError: PreviewJob = failedFields;
// @ts-expect-error Null is not an error code; a failed job names one.
const failedWithNullError: PreviewJob = { ...failedFields, error: null };
// @ts-expect-error A failure code comes from media, duration, limit, tooling or worker.
const failedWithUnknownCode: PreviewJob = { ...failedFields, error: "codec" };
// @ts-expect-error Lease is private to PreviewClaim.
const publicJobWithLease: PreviewJob = { ...queuedJob, lease: "L" };
// @ts-expect-error The public job carries the visuals, not a prepared receipt.
const publicJobWithReceipt: PreviewJob = { ...queuedJob, receipt: { version: 1, jobId: "J" } };

// AC-7 — PreviewJob rejects a ready state with a worker error.
// @ts-expect-error Only a failed job carries an error code.
const readyWithError: PreviewJob = { ...jobFields, state: "ready", error: "worker" };
// @ts-expect-error A queued job carries no error code either.
const queuedWithError: PreviewJob = { ...jobFields, state: "queued", error: "worker" };
// @ts-expect-error An interrupted projection is not a failed job; it carries no code.
const interruptedWithError: PreviewJob = { ...jobFields, state: "interrupted", error: "worker" };

// AC-8 — PreviewView accepts the empty latest and lastReady case.
const emptyView: PreviewView = {
  visuals: [null, null, null, null, null],
  visualMimes: [null, null, null, null, null],
  audioId: null,
  selected: [null, null, null, null, null],
  latest: null,
  lastReady: null,
};
const emptyViewResult: Result<PreviewView> = { ret: 0, data: emptyView };
const filledView: PreviewView = {
  visuals,
  visualMimes: ["image/png", "image/jpeg", "video/mp4", "image/png", null],
  audioId: "W",
  selected: ["F", "G", "H", "I", "K"],
  latest: failedJob,
  lastReady: readyJob,
};
const viewKeys: Expect<
  Equal<
    keyof PreviewView,
    "visuals" | "visualMimes" | "audioId" | "selected" | "latest" | "lastReady"
  >
> = true;
const viewMimeSlots: Expect<Equal<PreviewView["visualMimes"]["length"], 5>> = true;
const viewMime: Expect<
  Equal<PreviewView["visualMimes"][number], "image/png" | "image/jpeg" | "video/mp4" | null>
> = true;
const selectedSlots: Expect<Equal<PreviewView["selected"]["length"], 5>> = true;
const audioVisualMime: PreviewView = {
  ...emptyView,
  // @ts-expect-error Audio is not a visual MIME.
  visualMimes: ["audio/wav", null, null, null, null],
};
const shortMimeTuple: PreviewView = {
  ...emptyView,
  // @ts-expect-error The MIME tuple lines up with the five visual slots.
  visualMimes: ["image/png", "image/jpeg", "video/mp4", "image/png"],
};

/** One decoded VeyraStoryboard/1 board: style plus five ordered scenes. */
const board: PreviewClaim["board"] = {
  style: "Color",
  scenes: [
    { seconds: 4, line: "Hook line.", caption: "Hook caption", note: "" },
    { seconds: 6, line: "Setup line.", caption: "Setup caption", note: "steady" },
    { seconds: 6, line: "Change line.", caption: "Change caption", note: "" },
    { seconds: 7, line: "Result line.", caption: "Result caption", note: "" },
    { seconds: 7, line: "Takeaway line.", caption: "Takeaway caption", note: "land it" },
  ],
};

// AC-9 — PreviewClaim accepts the version 1 manifest with typed scenes and descriptors.
const claim: PreviewClaim = {
  version: 1,
  id: "J",
  topicId: "T",
  revisionId: "R",
  lease: "L",
  board,
  visuals,
  soundtrack: narration,
  inputs: [
    { source: "media", id: "A", mime: "image/png", bytes: 1024 },
    { source: "media", id: "B", mime: "image/jpeg", bytes: 2048 },
    { source: "media", id: "C", mime: "video/mp4", bytes: 4096 },
    { source: "take", id: "F", mime: "audio/flac", bytes: 8192 },
  ],
};
const claimResult: Result<PreviewClaim | null> = { ret: 0, data: claim };
const idleClaim: Result<PreviewClaim | null> = { ret: 0, data: null };
const claimKeys: Expect<
  Equal<
    keyof PreviewClaim,
    | "version"
    | "id"
    | "topicId"
    | "revisionId"
    | "lease"
    | "board"
    | "visuals"
    | "soundtrack"
    | "inputs"
  >
> = true;
const sceneKeys: Expect<
  Equal<keyof PreviewClaim["board"]["scenes"][number], "seconds" | "line" | "caption" | "note">
> = true;
const sceneSlots: Expect<Equal<PreviewClaim["board"]["scenes"]["length"], 5>> = true;
const descriptorKeys: Expect<
  Equal<keyof PreviewClaim["inputs"][number], "source" | "id" | "mime" | "bytes">
> = true;
const shortBoard: PreviewClaim = {
  ...claim,
  board: {
    style: "Color",
    // @ts-expect-error A claimed board keeps exactly five ordered scenes.
    scenes: [
      { seconds: 4, line: "Hook line.", caption: "Hook caption", note: "" },
      { seconds: 6, line: "Setup line.", caption: "Setup caption", note: "steady" },
      { seconds: 6, line: "Change line.", caption: "Change caption", note: "" },
      { seconds: 7, line: "Result line.", caption: "Result caption", note: "" },
    ],
  },
};
const descriptorWithPath: PreviewClaim = {
  ...claim,
  // @ts-expect-error A descriptor names its byte length, not a file path.
  inputs: [{ source: "media", id: "A", mime: "image/png", path: "/tmp/a.png" }],
};
const takeWithImageMime: PreviewClaim = {
  ...claim,
  // @ts-expect-error A take source is audio/flac and a media source never is.
  inputs: [{ source: "take", id: "F", mime: "image/png", bytes: 10 }],
};
const unknownSource: PreviewClaim = {
  ...claim,
  // @ts-expect-error There is no third descriptor source.
  inputs: [{ source: "asset", id: "A", mime: "image/png", bytes: 10 }],
};

// AC-10 — PreviewClaim rejects unsupported versions.
// @ts-expect-error PreviewClaim version is fixed at 1.
const unsupportedClaim: PreviewClaim = { ...claim, version: 2 };

// AC-11 — PreviewFinish accepts a leased artifact pair.
const finishArtifacts: PreviewFinish = { lease: "L", mp4: "AAAA", vtt: "V0VCVlRUCg==" };
const finishFailure: PreviewFinish = { lease: "L", error: "duration" };
const finishedJob: Result<PreviewJob> = { ret: 0, data: failedJob };
const finishKeys: Expect<Equal<keyof PreviewFinish, "lease" | "mp4" | "vtt" | "error">> = true;
// @ts-expect-error A finish needs its lease.
const finishWithoutLease: PreviewFinish = { mp4: "AAAA", vtt: "V0VCVlRUCg==" };
// @ts-expect-error A failure code comes from media, duration, limit, tooling or worker.
const unknownFailureCode: PreviewFinish = { lease: "L", error: "codec" };
const rawArtifactFinish: PreviewFinish = {
  lease: "L",
  // @ts-expect-error Artifacts travel as canonical base64 text, not raw bytes.
  mp4: new Uint8Array([1]),
  vtt: "V0VCVlRUCg==",
};

// AC-12 — PreviewFinish rejects a success missing its VTT.
// @ts-expect-error A successful finish carries the caption document beside the video.
const finishWithoutVtt: PreviewFinish = { lease: "L", mp4: "AAAA" };
// @ts-expect-error A successful finish carries the video beside the caption document.
const finishWithoutMp4: PreviewFinish = { lease: "L", vtt: "V0VCVlRUCg==" };

// AC-13 — PreviewFinish rejects a mixed failure and success payload.
// @ts-expect-error A finish reports either a failure code or the artifact pair.
const mixedFinish: PreviewFinish = {
  lease: "L",
  error: "media",
  mp4: "AAAA",
  vtt: "V0VCVlRUCg==",
};

void [
  visuals,
  wavQueue,
  silentQueue,
  queueKeys,
  visualSlots,
  visualSlot,
  numericVisual,
  sixVisuals,
  fourVisuals,
  silent,
  silentKeys,
  silentWithAsset,
  missingSoundtrack,
  unknownSoundtrack,
  wav,
  wavKeys,
  wavWithoutAsset,
  wavWithNullAsset,
  narration,
  narrationKeys,
  narrationSlots,
  fourTakes,
  nullTake,
  narrationWithAsset,
  jobFields,
  queuedJob,
  runningJob,
  interruptedJob,
  readyJob,
  failedJob,
  jobStates,
  jobKeys,
  failedWithoutError,
  failedWithNullError,
  failedWithUnknownCode,
  publicJobWithLease,
  publicJobWithReceipt,
  readyWithError,
  queuedWithError,
  interruptedWithError,
  emptyView,
  emptyViewResult,
  filledView,
  viewKeys,
  viewMimeSlots,
  viewMime,
  selectedSlots,
  audioVisualMime,
  shortMimeTuple,
  board,
  claim,
  claimResult,
  idleClaim,
  claimKeys,
  sceneKeys,
  sceneSlots,
  descriptorKeys,
  shortBoard,
  descriptorWithPath,
  takeWithImageMime,
  unknownSource,
  unsupportedClaim,
  finishArtifacts,
  finishFailure,
  finishedJob,
  finishKeys,
  finishWithoutLease,
  unknownFailureCode,
  rawArtifactFinish,
  finishWithoutVtt,
  finishWithoutMp4,
  mixedFinish,
];
