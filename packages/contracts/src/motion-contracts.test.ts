import type {
  MediaAsset,
  MotionBeat,
  MotionChoice,
  MotionClaim,
  MotionFinish,
  MotionJob,
  MotionProvenance,
  MotionView,
  QueueMotion,
  Result,
} from "./index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

/** The documented motion request body, one per visual beat. */
const hookQueue: QueueMotion = {
  requestId: "Q",
  beat: "Hook",
  sourceAssetId: "A",
  direction: "Move slowly toward the subject. Keep its shape fixed.",
  seed: 42,
  workflow: "wan22-i2v-v1",
  allowTransfer: true,
};

// AC-1 — QueueMotion accepts the documented request for each visual beat.
const setupQueue: QueueMotion = { ...hookQueue, beat: "Setup" };
const changeQueue: QueueMotion = { ...hookQueue, beat: "Change" };
const resultQueue: QueueMotion = { ...hookQueue, beat: "Result" };
const takeawayQueue: QueueMotion = { ...hookQueue, beat: "Takeaway" };
const beats: Expect<Equal<MotionBeat, "Hook" | "Setup" | "Change" | "Result" | "Takeaway">> = true;
const queueKeys: Expect<
  Equal<
    keyof QueueMotion,
    "requestId" | "beat" | "sourceAssetId" | "direction" | "seed" | "workflow" | "allowTransfer"
  >
> = true;
const queueSeed: Expect<Equal<QueueMotion["seed"], number>> = true;
const queueWorkflow: Expect<Equal<QueueMotion["workflow"], "wan22-i2v-v1" | "wan22-5b-shift5-v1" | "wan22-a14b-v1">> = true;
const queueConsent: Expect<Equal<QueueMotion["allowTransfer"], true>> = true;
const zeroSeedQueue: QueueMotion = { ...hookQueue, seed: 0 };
const maxSeedQueue: QueueMotion = { ...hookQueue, seed: 2147483647 };

// AC-2 — QueueMotion rejects Audio.
const audioQueue: QueueMotion = {
  ...hookQueue,
  // @ts-expect-error Audio is a media slot, not a visual beat a motion clip can replace.
  beat: "Audio",
};

// AC-3 — QueueMotion rejects omitted or false allowTransfer.
const { allowTransfer: _allowTransfer, ...queueWithoutConsent } = hookQueue;
// @ts-expect-error Permission to animate this image and transfer it is required.
const missingConsentQueue: QueueMotion = queueWithoutConsent;
const falseConsentQueue: QueueMotion = {
  ...hookQueue,
  // @ts-expect-error Consent is the literal true; false is refused.
  allowTransfer: false,
};

// AC-4 — QueueMotion rejects a different workflow or a string seed.
const otherWorkflowQueue: QueueMotion = {
  ...hookQueue,
  // @ts-expect-error Only registered workflow versions are accepted.
  workflow: "wan22-i2v-v0",
};
const stringSeedQueue: QueueMotion = {
  ...hookQueue,
  // @ts-expect-error The seed is a number, not text.
  seed: "42",
};

/** The public metadata every motion job carries, without its lifecycle state. */
const motionJobFields = {
  id: "J",
  revisionId: "R",
  beat: "Hook",
  sourceAssetId: "A",
  direction: "Move slowly toward the subject. Keep its shape fixed.",
  seed: 42,
  workflow: "wan22-i2v-v1",
} as const;

// AC-5 — MotionJob accepts all five states with nullable assetId.
const queuedMotionJob: MotionJob = { ...motionJobFields, state: "queued", assetId: null };
const runningMotionJob: MotionJob = { ...motionJobFields, state: "running", assetId: null };
const interruptedMotionJob: MotionJob = { ...motionJobFields, state: "interrupted", assetId: null };
const failedMotionJob: MotionJob = { ...motionJobFields, state: "failed", assetId: null };
const readyMotionJob: MotionJob = { ...motionJobFields, state: "ready", assetId: null };
const promotedMotionJob: MotionJob = { ...motionJobFields, state: "ready", assetId: "B" };
const motionJobStates: Expect<
  Equal<MotionJob["state"], "queued" | "running" | "interrupted" | "failed" | "ready">
> = true;
const motionJobAssetId: Expect<Equal<MotionJob["assetId"], string | null>> = true;
const motionJobBeat: Expect<Equal<MotionJob["beat"], MotionBeat>> = true;
const motionJobWorkflow: Expect<Equal<MotionJob["workflow"], "wan22-i2v-v1" | "wan22-5b-shift5-v1" | "wan22-a14b-v1">> = true;
const motionJobKeys: Expect<
  Equal<
    keyof MotionJob,
    | "id"
    | "revisionId"
    | "beat"
    | "sourceAssetId"
    | "direction"
    | "seed"
    | "workflow"
    | "state"
    | "assetId"
  >
> = true;
const completedMotionJob: MotionJob = {
  ...motionJobFields,
  // @ts-expect-error Completed is not a motion state.
  state: "completed",
  assetId: null,
};
const numericAssetMotionJob: MotionJob = {
  ...motionJobFields,
  state: "ready",
  // @ts-expect-error A promoted asset id is a UUID string, not a number.
  assetId: 7,
};
// @ts-expect-error Every job states its assetId, null until a clip is used.
const motionJobWithoutAssetId: MotionJob = { ...motionJobFields, state: "queued" };

// AC-6 — MotionJob rejects lease and clipBase64 in separate creator literals.
// @ts-expect-error The worker lease is private to MotionClaim.
const motionJobWithLease: MotionJob = { ...queuedMotionJob, lease: "L" };
// @ts-expect-error Candidate bytes stay private to the job until first use.
const motionJobWithClipBase64: MotionJob = { ...readyMotionJob, clipBase64: "AAAA" };

// AC-7 — MotionView requires revisionId and an ordered array of MotionJob values.
const motionView: MotionView = { revisionId: "R", jobs: [queuedMotionJob, readyMotionJob] };
const emptyMotionView: MotionView = { revisionId: "R", jobs: [] };
const motionViewResult: Result<MotionView> = { ret: 0, data: motionView };
const motionViewKeys: Expect<Equal<keyof MotionView, "revisionId" | "jobs">> = true;
const motionViewJobs: Expect<Equal<MotionView["jobs"], MotionJob[]>> = true;
// @ts-expect-error A motion view names the saved revision it belongs to.
const motionViewWithoutRevision: MotionView = { jobs: [] };
// @ts-expect-error A motion view lists its jobs, empty before the first request.
const motionViewWithoutJobs: MotionView = { revisionId: "R" };
const motionViewWithRecord: MotionView = {
  revisionId: "R",
  // @ts-expect-error Jobs stay in insertion order as an array.
  jobs: { Hook: "J" },
};
const motionViewWithClaim: MotionView = {
  revisionId: "R",
  // @ts-expect-error The jobs array holds public jobs, never a worker claim.
  jobs: [{ version: 1, id: "J", lease: "L" }],
};

// AC-8 — MotionChoice accepts use and restore with expectedAssetId and rejects a missing guard.
const useChoice: MotionChoice = { action: "use", expectedAssetId: "A" };
const restoreChoice: MotionChoice = { action: "restore", expectedAssetId: "B" };
const choiceKeys: Expect<Equal<keyof MotionChoice, "action" | "expectedAssetId">> = true;
const choiceActions: Expect<Equal<MotionChoice["action"], "use" | "restore">> = true;
const choiceGuard: Expect<Equal<MotionChoice["expectedAssetId"], string>> = true;
// @ts-expect-error A choice names the slot it was decided against.
const choiceWithoutGuard: MotionChoice = { action: "use" };
const nullGuardChoice: MotionChoice = {
  action: "restore",
  // @ts-expect-error The expected asset id is a UUID string, never null.
  expectedAssetId: null,
};
const unknownActionChoice: MotionChoice = {
  // @ts-expect-error Discard is not a motion choice action.
  action: "discard",
  expectedAssetId: "A",
};

// AC-9 — MotionClaim accepts the version 1 claim with image MIME and base64.
const motionClaim: MotionClaim = {
  version: 1,
  id: "J",
  lease: "L",
  workflow: "wan22-i2v-v1",
  direction: "Move slowly toward the subject. Keep its shape fixed.",
  seed: 42,
  image: { mime: "image/png", base64: "iVBORw0KGgo=" },
};
const jpegMotionClaim: MotionClaim = {
  ...motionClaim,
  image: { mime: "image/jpeg", base64: "/9j/2Q==" },
};
const motionClaimResult: Result<MotionClaim | null> = { ret: 0, data: motionClaim };
const idleMotionClaimResult: Result<MotionClaim | null> = { ret: 0, data: null };
const motionClaimKeys: Expect<
  Equal<
    keyof MotionClaim,
    "version" | "id" | "lease" | "workflow" | "direction" | "seed" | "image"
  >
> = true;
const motionClaimImageKeys: Expect<Equal<keyof MotionClaim["image"], "mime" | "base64">> = true;
const motionClaimImageMime: Expect<
  Equal<MotionClaim["image"]["mime"], "image/png" | "image/jpeg">
> = true;
const motionClaimWorkflow: Expect<Equal<MotionClaim["workflow"], "wan22-i2v-v1" | "wan22-5b-shift5-v1" | "wan22-a14b-v1">> = true;
const motionClaimWithoutBytes: MotionClaim = {
  ...motionClaim,
  // @ts-expect-error The claim carries the still bytes as base64.
  image: { mime: "image/png" },
};

// AC-10 — MotionClaim rejects a video image MIME and unknown versions.
const videoImageClaim: MotionClaim = {
  ...motionClaim,
  // @ts-expect-error A motion source is one still, never footage or audio.
  image: { mime: "video/mp4", base64: "AAAAIGZ0eXA=" },
};
const audioImageClaim: MotionClaim = {
  ...motionClaim,
  // @ts-expect-error A motion source is one still, never audio.
  image: { mime: "audio/wav", base64: "UklGRg==" },
};
// @ts-expect-error MotionClaim version is fixed at 1.
const unsupportedVersionClaim: MotionClaim = { ...motionClaim, version: 2 };
const unknownWorkflowClaim: MotionClaim = {
  ...motionClaim,
  // @ts-expect-error Only registered workflow versions are claimed.
  workflow: "wan22-i2v-v0",
};

// AC-11 — MotionFinish accepts a lease with either base64 text or null and rejects missing lease.
const finishMotionClip: MotionFinish = { lease: "L", clipBase64: "AAAAIGZ0eXA=" };
const finishMotionFailure: MotionFinish = { lease: "L", clipBase64: null };
const motionFinishKeys: Expect<Equal<keyof MotionFinish, "lease" | "clipBase64">> = true;
const motionFinishClip: Expect<Equal<MotionFinish["clipBase64"], string | null>> = true;
// @ts-expect-error A finish report needs the lease it was claimed with.
const motionFinishWithoutLease: MotionFinish = { clipBase64: "AAAAIGZ0eXA=" };
// @ts-expect-error clipBase64 is required, with null meaning a failed attempt.
const motionFinishWithoutClip: MotionFinish = { lease: "L" };
const rawClipFinish: MotionFinish = {
  lease: "L",
  // @ts-expect-error Clip bytes travel as canonical base64 text, not raw bytes.
  clipBase64: new Uint8Array([1]),
};

/** A derived clip's metadata, without the provenance recorded on it. */
const generatedAssetFields = {
  id: "B",
  name: "hook-motion.mp4",
  mime: "video/mp4",
  size: 2048,
  rights: "Original work",
} as const;
const completeProvenance: MotionProvenance = {
  jobId: "J",
  sourceAssetId: "A",
  revisionId: "R",
  beat: "Hook",
  workflow: "wan22-i2v-v1",
};

// AC-12 — MediaAsset accepts original metadata and the documented generated provenance.
const originalStillAsset: MediaAsset = {
  id: "A",
  name: "demo.png",
  mime: "image/png",
  size: 8,
  rights: "Original work",
};
const originalFootageAsset: MediaAsset = {
  id: "C",
  name: "demo.mp4",
  mime: "video/mp4",
  size: 1024,
  rights: "Licensed footage",
};
const generatedAsset: MediaAsset = { ...generatedAssetFields, generated: completeProvenance };
const generatedAssetResult: Result<MediaAsset> = { ret: 0, data: generatedAsset };
const provenanceKeys: Expect<
  Equal<keyof MotionProvenance, "jobId" | "sourceAssetId" | "revisionId" | "beat" | "workflow">
> = true;
const provenanceBeat: Expect<Equal<MotionProvenance["beat"], MotionBeat>> = true;
const provenanceWorkflow: Expect<Equal<MotionProvenance["workflow"], "wan22-i2v-v1" | "wan22-5b-shift5-v1" | "wan22-a14b-v1">> = true;
const assetGenerated: Expect<
  Equal<MediaAsset["generated"], MotionProvenance | undefined>
> = true;
const takeawayGeneratedAsset: MediaAsset = {
  ...generatedAssetFields,
  generated: { ...completeProvenance, beat: "Takeaway" },
};
const assetKeys: Expect<
  Equal<keyof MediaAsset, "id" | "name" | "mime" | "size" | "rights" | "generated">
> = true;

// AC-12 — generated provenance belongs to derived MP4 metadata only.
const stillAssetFields = {
  id: "A",
  name: "demo.png",
  mime: "image/png",
  size: 8,
  rights: "Original work",
} as const;
const jpegAssetFields = { ...stillAssetFields, name: "demo.jpg", mime: "image/jpeg" } as const;
const wavAssetFields = { ...stillAssetFields, name: "demo.wav", mime: "audio/wav" } as const;
// @ts-expect-error A PNG still never claims a motion job produced it.
const pngWithProvenance: MediaAsset = { ...stillAssetFields, generated: completeProvenance };
// @ts-expect-error A JPEG still never claims a motion job produced it.
const jpegWithProvenance: MediaAsset = { ...jpegAssetFields, generated: completeProvenance };
// @ts-expect-error An audio import never claims a motion job produced it.
const wavWithProvenance: MediaAsset = { ...wavAssetFields, generated: completeProvenance };

// AC-13 — MediaAsset rejects incomplete generated provenance.
const provenanceWithoutJobId: MediaAsset = {
  ...generatedAssetFields,
  // @ts-expect-error Provenance names the job that produced the clip.
  generated: { sourceAssetId: "A", revisionId: "R", beat: "Hook", workflow: "wan22-i2v-v1" },
};
const provenanceWithoutSource: MediaAsset = {
  ...generatedAssetFields,
  // @ts-expect-error Provenance names the still the clip was generated from.
  generated: { jobId: "J", revisionId: "R", beat: "Hook", workflow: "wan22-i2v-v1" },
};
const provenanceWithoutRevision: MediaAsset = {
  ...generatedAssetFields,
  // @ts-expect-error Provenance names the one revision that owns the clip.
  generated: { jobId: "J", sourceAssetId: "A", beat: "Hook", workflow: "wan22-i2v-v1" },
};
const provenanceWithoutBeat: MediaAsset = {
  ...generatedAssetFields,
  // @ts-expect-error Provenance names the beat the clip replaces.
  generated: { jobId: "J", sourceAssetId: "A", revisionId: "R", workflow: "wan22-i2v-v1" },
};
const provenanceWithoutWorkflow: MediaAsset = {
  ...generatedAssetFields,
  // @ts-expect-error Provenance names the pinned workflow that produced the clip.
  generated: { jobId: "J", sourceAssetId: "A", revisionId: "R", beat: "Hook" },
};
const emptyProvenance: MediaAsset = {
  ...generatedAssetFields,
  // @ts-expect-error Partial provenance is refused; every field is required.
  generated: {},
};
const audioProvenance: MediaAsset = {
  ...generatedAssetFields,
  generated: {
    ...completeProvenance,
    // @ts-expect-error Audio is not a visual beat a generated clip can replace.
    beat: "Audio",
  },
};
const unpinnedWorkflowProvenance: MediaAsset = {
  ...generatedAssetFields,
  generated: {
    ...completeProvenance,
    // @ts-expect-error Provenance requires a registered workflow version.
    workflow: "wan22-i2v-v0",
  },
};

void [
  hookQueue,
  setupQueue,
  changeQueue,
  resultQueue,
  takeawayQueue,
  beats,
  queueKeys,
  queueSeed,
  queueWorkflow,
  queueConsent,
  zeroSeedQueue,
  maxSeedQueue,
  audioQueue,
  missingConsentQueue,
  falseConsentQueue,
  otherWorkflowQueue,
  stringSeedQueue,
  motionJobFields,
  queuedMotionJob,
  runningMotionJob,
  interruptedMotionJob,
  failedMotionJob,
  readyMotionJob,
  promotedMotionJob,
  motionJobStates,
  motionJobAssetId,
  motionJobBeat,
  motionJobWorkflow,
  motionJobKeys,
  completedMotionJob,
  numericAssetMotionJob,
  motionJobWithoutAssetId,
  motionJobWithLease,
  motionJobWithClipBase64,
  motionView,
  emptyMotionView,
  motionViewResult,
  motionViewKeys,
  motionViewJobs,
  motionViewWithoutRevision,
  motionViewWithoutJobs,
  motionViewWithRecord,
  motionViewWithClaim,
  useChoice,
  restoreChoice,
  choiceKeys,
  choiceActions,
  choiceGuard,
  choiceWithoutGuard,
  nullGuardChoice,
  unknownActionChoice,
  motionClaim,
  jpegMotionClaim,
  motionClaimResult,
  idleMotionClaimResult,
  motionClaimKeys,
  motionClaimImageKeys,
  motionClaimImageMime,
  motionClaimWorkflow,
  motionClaimWithoutBytes,
  videoImageClaim,
  audioImageClaim,
  unsupportedVersionClaim,
  unknownWorkflowClaim,
  finishMotionClip,
  finishMotionFailure,
  motionFinishKeys,
  motionFinishClip,
  motionFinishWithoutLease,
  motionFinishWithoutClip,
  rawClipFinish,
  generatedAssetFields,
  completeProvenance,
  originalStillAsset,
  originalFootageAsset,
  generatedAsset,
  generatedAssetResult,
  provenanceKeys,
  provenanceBeat,
  provenanceWorkflow,
  assetGenerated,
  takeawayGeneratedAsset,
  assetKeys,
  stillAssetFields,
  jpegAssetFields,
  wavAssetFields,
  pngWithProvenance,
  jpegWithProvenance,
  wavWithProvenance,
  provenanceWithoutJobId,
  provenanceWithoutSource,
  provenanceWithoutRevision,
  provenanceWithoutBeat,
  provenanceWithoutWorkflow,
  emptyProvenance,
  audioProvenance,
  unpinnedWorkflowProvenance,
];
