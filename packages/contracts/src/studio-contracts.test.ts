import type {
  PreviewBoard,
  Result,
  RunView,
  StudioAction,
  StudioAlignmentPayload,
  StudioApproveAction,
  StudioAudioDescriptor,
  StudioBlocker,
  StudioBlock,
  StudioCandidate,
  StudioCandidates,
  StudioChange,
  StudioChangePreview,
  StudioCitation,
  StudioCitationRefs,
  StudioCover,
  StudioCue,
  StudioDisclosure,
  StudioEligibility,
  StudioExcerpt,
  StudioFileLink,
  StudioFileName,
  StudioJob,
  StudioJobFailure,
  StudioJobFinish,
  StudioJobInput,
  StudioJobLease,
  StudioJobRenew,
  StudioJobStep,
  StudioLimits,
  StudioNarrationPayload,
  StudioNarrationResult,
  StudioNextAction,
  StudioOutgoingInput,
  StudioPackage,
  StudioPackageSelection,
  StudioPreferences,
  StudioPrepare,
  StudioPrompt,
  StudioPronunciationAlias,
  StudioRenderPayload,
  StudioRenderResult,
  StudioRunStatus,
  StudioSaveAction,
  StudioStage,
  StudioStart,
  StudioUsage,
  StudioVisualAsset,
  StudioVisualsPayload,
  StudioVisualsResult,
  StudioWorkerCapabilities,
  StudioWorkerHeartbeat,
  StudioWorkerStatus,
} from "./index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

/** One synthetic prompt template shown before consenting. */
const prompt: StudioPrompt = {
  number: 1,
  stage: "brief",
  template: "Draft the brief from the cited excerpts.",
};
/** One synthetic catalog excerpt; its text is untrusted and never dereferenced. */
const excerpt: StudioExcerpt = {
  id: "E1",
  title: "Synthetic catalog entry",
  citation: "Synthetic catalog, entry E1",
  text: "Synthetic source text kept well under 2000 characters.",
};
const preferences: StudioPreferences = { voice: "Puck", speed: 95, style: "Color" };
const nextAction: StudioNextAction = { kind: "set-up-ai", label: "Set up AI" };
const blocker: StudioBlocker = {
  code: "setup-required",
  message: "Configure one local Nax-AI pair on the host before starting a draft.",
  nextAction,
};
const outgoing: StudioOutgoingInput[] = [
  "topic",
  "source-excerpts",
  "preferences",
  "intermediate-text",
  "change-instructions",
];
const disclosure: StudioDisclosure = {
  destination: { provider: "nax", modelId: "nax-writing-1" },
  inputs: outgoing,
  completions: 8,
  responseChars: 16000,
  changeScope: "named-outputs",
};
const limits: StudioLimits = {
  previewSeconds: 600,
  consentSeconds: 3600,
  excerptCount: 8,
  excerptChars: 2000,
  completions: 8,
  responseChars: 16000,
  boardCodePoints: 4000,
};
const change: StudioChange = { text: "Slow the Hook narration.", targets: ["narration", "storyboard"] };
const changePreview: StudioChangePreview = {
  change,
  affected: [
    {
      output: "Video",
      stages: ["narration", "alignment", "render"],
      reason: "Narration timing changes dependents.",
    },
  ],
};

// AC-1 — StudioPrepare accepts the provider disclosure and consent limits.
const prepare: StudioPrepare = {
  token: "prepare-token",
  expiresAt: "2026-01-01T00:10:00.000Z",
  topic: { title: "Synthetic topic", format: "Video", style: "Color" },
  provider: { provider: "nax", modelId: "nax-writing-1" },
  prompts: [prompt],
  excerpts: [excerpt],
  claimExcerptIds: ["K1"],
  preferences,
  blockers: [],
  limits,
  disclosure,
  change: null,
};
const prepareResult: Result<StudioPrepare> = { ret: 0, data: prepare };
const prepareKeys: Expect<
  Equal<
    keyof StudioPrepare,
    | "token"
    | "expiresAt"
    | "topic"
    | "provider"
    | "prompts"
    | "excerpts"
    | "claimExcerptIds"
    | "preferences"
    | "brand"
    | "turnedDown"
    | "blockers"
    | "limits"
    | "disclosure"
    | "change"
  >
> = true;
const disclosureKeys: Expect<
  Equal<
    keyof StudioDisclosure,
    "destination" | "inputs" | "completions" | "responseChars" | "changeScope"
  >
> = true;
const limitKeys: Expect<
  Equal<
    keyof StudioLimits,
    | "previewSeconds"
    | "consentSeconds"
    | "excerptCount"
    | "excerptChars"
    | "completions"
    | "responseChars"
    | "boardCodePoints"
  >
> = true;

// AC-1 — an unconfigured installation still prepares with its setup blocker.
const setupPrepare: StudioPrepare = {
  ...prepare,
  provider: null,
  disclosure: { ...disclosure, destination: null },
  blockers: [blocker],
};
// AC-1 — a revision preparation previews only its validated targets.
const revisionPrepare: StudioPrepare = { ...prepare, change: changePreview };

// AC-1 — StudioPrepare rejects a missing provider disclosure.
const { disclosure: _disclosure, ...prepareWithoutDisclosure } = prepare;
// @ts-expect-error A preparation must disclose what leaves the API.
const missingDisclosure: StudioPrepare = prepareWithoutDisclosure;
const { limits: _limits, ...prepareWithoutLimits } = prepare;
// @ts-expect-error A preparation must state its consent and evidence limits.
const missingLimits: StudioPrepare = prepareWithoutLimits;

// AC-1 — StudioPrepare rejects a disclosure missing its destination or budget.
const { destination: _destination, ...disclosureWithoutDestination } = disclosure;
// @ts-expect-error The disclosure identifies the destination pair.
const missingDestination: StudioDisclosure = disclosureWithoutDestination;
const unlimitedDisclosure: StudioDisclosure = {
  ...disclosure,
  // @ts-expect-error One consent purchases at most eight completions.
  completions: 9,
};
const longerResponses: StudioDisclosure = {
  ...disclosure,
  // @ts-expect-error Responses are capped at 16000 characters before validation.
  responseChars: 16001,
};
const broaderScope: StudioDisclosure = {
  ...disclosure,
  // @ts-expect-error A change may only rerun the outputs it names.
  changeScope: "all-outputs",
};
const undeclaredInput: StudioDisclosure = {
  ...disclosure,
  // @ts-expect-error Secrets are never a disclosed input category.
  inputs: ["topic", "secrets"],
};

// AC-1 — StudioLimits pins the ten-minute preview and fixed evidence limits.
const overExcerpts: StudioLimits = {
  ...limits,
  // @ts-expect-error Ranking includes at most eight excerpts.
  excerptCount: 9,
};
const longExcerpt: StudioLimits = {
  ...limits,
  // @ts-expect-error Each included excerpt is limited to 2000 characters.
  excerptChars: 2001,
};
const longPreview: StudioLimits = {
  ...limits,
  // @ts-expect-error A preparation token expires after ten minutes.
  previewSeconds: 601,
};
const longConsent: StudioLimits = {
  ...limits,
  // @ts-expect-error Consent authorizes new dispatches for one hour only.
  consentSeconds: 3601,
};
const overCompletions: StudioLimits = {
  ...limits,
  // @ts-expect-error One consent buys at most eight completions including retries.
  completions: 9,
};
const hugeBoard: StudioLimits = {
  ...limits,
  // @ts-expect-error A serialized board is kept within 4000 code points.
  boardCodePoints: 4001,
};

// AC-1 — prepared templates, excerpts, preferences and blockers stay typed.
const badPrompt: StudioPrompt = {
  number: 1,
  // @ts-expect-error A prompt template names one studio stage.
  stage: "publish",
  template: "Never publish.",
};
// @ts-expect-error An excerpt is untrusted text with its citation metadata.
const excerptWithoutText: StudioExcerpt = { id: "E1", title: "Synthetic", citation: "Synthetic" };
// @ts-expect-error Preferences never hold credentials.
const leakedPreference: StudioPreferences = { ...preferences, apiKey: "secret" };
// @ts-expect-error A blocker offers one documented next action kind.
const unknownAction: StudioNextAction = { kind: "auto-publish", label: "Publish" };
// @ts-expect-error Free text may only target validated change targets.
const unknownTarget: StudioChange = { text: "Rewrite everything.", targets: ["publication"] };

/** One confirmed start for a new topic, echoing the prepared token. */
const startRequestId = "00000000-0000-4000-8000-000000000001";

// AC-2 — StudioStart accepts the explicit consent for a prepared token.
const start: StudioStart = { requestId: startRequestId, token: "prepare-token", consent: true };
const startKeys: Expect<Equal<keyof StudioStart, "requestId" | "token" | "consent">> = true;
const startConsent: Expect<Equal<StudioStart["consent"], true>> = true;

// AC-2 — StudioStart rejects missing consent in a typed fixture.
const { consent: _consent, ...startWithoutConsent } = start;
// @ts-expect-error Starting a run needs the creator's explicit consent.
const missingConsent: StudioStart = startWithoutConsent;
const falseConsent: StudioStart = {
  ...start,
  // @ts-expect-error Consent is the literal true; false never starts a run.
  consent: false,
};
const textConsent: StudioStart = {
  ...start,
  // @ts-expect-error Consent is not free text.
  consent: "yes",
};
// @ts-expect-error A start echoes the token the preparation returned.
const startWithoutToken: StudioStart = { requestId: startRequestId, consent: true };
// @ts-expect-error Every submission is identified by one request id.
const startWithoutRequestId: StudioStart = { token: "prepare-token", consent: true };

/** The progress fields every reported stage carries, whatever its state. */
const stageFields = { stage: "render", label: "Render", completed: 0, total: 1 } as const;

// AC-3 — RunView stages accept pending, running, done, skipped, blocked and failed.
const pendingStage: StudioStage = { ...stageFields, state: "pending" };
const runningStage: StudioStage = { ...stageFields, state: "running" };
const doneStage: StudioStage = { ...stageFields, state: "done", completed: 1 };
const skippedStage: StudioStage = { ...stageFields, state: "skipped" };
const blockedStage: StudioStage = {
  ...stageFields,
  state: "blocked",
  reason: "Waiting for local worker.",
};
const failedStage: StudioStage = {
  ...stageFields,
  state: "failed",
  reason: "FFmpeg is unavailable.",
};
const stageStates: Expect<
  Equal<StudioStage["state"], "pending" | "running" | "done" | "skipped" | "blocked" | "failed">
> = true;
const stageKeys: Expect<
  Equal<keyof StudioStage, "stage" | "label" | "completed" | "total" | "state" | "reason">
> = true;

// AC-3 — RunView requires a reason for a blocked stage.
const blockedStageFields = { ...stageFields, state: "blocked" } as const;
// @ts-expect-error A blocked stage states why it is blocked.
const blockedWithoutReason: StudioStage = blockedStageFields;
const blockedWithNullReason: StudioStage = {
  ...blockedStageFields,
  // @ts-expect-error A block reason is text, never null.
  reason: null,
};
// @ts-expect-error A failed stage likewise states why it failed.
const failedWithoutReason: StudioStage = { ...stageFields, state: "failed" };
// @ts-expect-error A healthy stage carries no block reason.
const doneWithReason: StudioStage = { ...stageFields, state: "done", completed: 1, reason: "Nothing blocked." };

// AC-3 — RunView exposes usage, eligibility, allowlisted files and worker state.
const usage: StudioUsage = { completions: 2, remaining: 6 };
const eligibility: StudioEligibility = {
  post: { eligible: true, blockedBy: null },
  video: { eligible: false, blockedBy: "approval" },
  both: { eligible: false, blockedBy: "approval" },
};
const postFile: StudioFileLink = {
  name: "post.txt",
  href: "/api/topics/T/studio/runs/R/files/post.txt",
  mime: "text/plain",
  bytes: 128,
};
// @ts-expect-error Only allowlisted artifact names are served.
const traversalFile: StudioFileName = "../post.txt";
const badFileMime: StudioFileLink = {
  ...postFile,
  // @ts-expect-error A file link reports a documented artifact MIME type.
  mime: "application/zip",
};
const waitingWorker: StudioWorkerStatus = { lastHeartbeatAt: null, online: false };
const offlineWorker: StudioWorkerStatus = {
  lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
  online: false,
};

const runView: RunView = {
  topicId: "T",
  runId: "R",
  version: 3,
  format: "Both",
  status: "blocked",
  stages: [doneStage, blockedStage],
  nextAction: { kind: "recheck", label: "Check again" },
  reason: "Waiting for local worker.",
  usage,
  candidates: { brief: null, post: null, video: null },
  citations: [],
  files: [postFile],
  eligibility,
  worker: offlineWorker,
};
const runViewResult: Result<RunView> = { ret: 0, data: runView };
const renderedRunView: RunView = { ...runView, renderJobId: "reviewed-render" };
const unrenderedRunView: RunView = { ...runView, renderJobId: null };
const invalidRenderJob: RunView = {
  ...runView,
  // @ts-expect-error A completed render is identified by a string, never a number.
  renderJobId: 1,
};
void [renderedRunView, unrenderedRunView, invalidRenderJob];
const runStatuses: Expect<
  Equal<StudioRunStatus, "queued" | "running" | "blocked" | "stopped" | "failed" | "review" | "approved">
> = true;
const runViewKeys: Expect<
  Equal<
    keyof RunView,
    | "automatic"
    | "topicId"
    | "footage"
    | "runId"
    | "version"
    | "format"
    | "status"
    | "stages"
    | "nextAction"
    | "reason"
    | "usage"
    | "candidates"
    | "citations"
    | "files"
    | "example"
    | "words"
    | "renderJobId"
    | "eligibility"
    | "worker"
  >
> = true;
const unknownStatusView: RunView = {
  ...runView,
  // @ts-expect-error Completed is not a public run status; never inferred.
  status: "completed",
};
const blockedRunFields = { ...runView, stages: [blockedStageFields] } as const;
// @ts-expect-error A RunView containing a blocked stage must carry its reason.
const runWithUnreasonedBlock: RunView = blockedRunFields;
const postOnlyView: RunView = {
  ...runView,
  format: "Post",
  status: "review",
  stages: [doneStage],
  nextAction: null,
  reason: null,
  usage: { completions: 0, remaining: 8 },
  files: [],
  worker: null,
};

/** One synthetic VeyraStoryboard/1 board of five ordered scenes. */
const studioBoard: PreviewBoard = {
  style: "Color",
  scenes: [
    { seconds: 4, line: "Hook line.", caption: "Hook caption", note: "Hook note" },
    { seconds: 6, line: "Setup line.", caption: "Setup caption", note: "" },
    { seconds: 6, line: "Change line.", caption: "Change caption", note: "" },
    { seconds: 7, line: "Result line.", caption: "Result caption", note: "" },
    { seconds: 7, line: "Takeaway line.", caption: "Takeaway caption", note: "Land it." },
  ],
};
const citation: StudioCitation = {
  id: "C1",
  excerptId: "E1",
  claimId: "K1",
  title: "Synthetic catalog entry",
  citation: "Synthetic catalog, entry E1",
  quote: "Synthetic source text kept well under 2000 characters.",
};
const citationKeys: Expect<
  Equal<keyof StudioCitation, "id" | "excerptId" | "claimId" | "title" | "citation" | "quote">
> = true;
const factualBlock: StudioBlock = {
  kind: "factual",
  text: "Synthetic source text is kept short.",
  citations: ["C1"],
};
const plainBlock: StudioBlock = { kind: "plain", text: "Try this today." };
const blockKeys: Expect<Equal<keyof StudioBlock, "kind" | "text" | "citations">> = true;
const citationRefs: StudioCitationRefs = ["C1", "C2"];
// @ts-expect-error A factual block needs at least one citation reference.
const emptyRefs: StudioCitationRefs = [];
const candidateFields = {
  id: "C",
  runId: "R",
  version: 1,
  inputDigest: "sha256:abc",
  dependencies: ["evidence", "brief"],
  citations: [citation],
};

// AC-4 — StudioCandidate accepts grounded Brief, Post and Video candidates.
const briefCandidate: StudioCandidate = {
  ...candidateFields,
  shape: 2,
  output: "Brief",
  brief: {
    audience: "New creators",
    question: "How do I start?",
    answer: "Start with one grounded claim.",
    example: "A synthetic example.",
    evidence: [factualBlock],
  },
};
const postCandidate: StudioCandidate = {
  ...candidateFields,
  shape: 2,
  output: "Post",
  blocks: [factualBlock, plainBlock],
  short: "Try one grounded claim today.",
  shortBlocks: [factualBlock],
};
// A candidate stored before typed assertion references keeps its copy unmapped.
const legacyPostCandidate: StudioCandidate = {
  ...candidateFields,
  shape: 1,
  output: "Post",
  blocks: [factualBlock, plainBlock],
  short: "Try one grounded claim today.",
};
const videoCandidate: StudioCandidate = {
  ...candidateFields,
  shape: 2,
  output: "Video",
  storyboard: studioBoard,
  short: "Try one grounded claim today.",
  shortBlocks: [factualBlock],
  shortCitationOwner: "Post",
  sceneCitations: [["C1"], ["C1"], ["C1"], ["C1"], ["C1"]],
};
const candidates: StudioCandidates = {
  brief: briefCandidate,
  post: postCandidate,
  video: videoCandidate,
};
const briefCandidateKeys: Expect<
  Equal<
    keyof Extract<StudioCandidate, { output: "Brief" }>,
    | "id"
    | "runId"
    | "version"
    | "inputDigest"
    | "dependencies"
    | "citations"
    | "shape"
    | "output"
    | "brief"
  >
> = true;
const postCandidateKeys: Expect<
  Equal<
    keyof Extract<StudioCandidate, { output: "Post"; shape: 2 }>,
    | "id"
    | "runId"
    | "version"
    | "inputDigest"
    | "dependencies"
    | "citations"
    | "shape"
    | "output"
    | "blocks"
    | "short"
    | "shortBlocks"
  >
> = true;
const legacyPostCandidateKeys: Expect<
  Equal<
    keyof Extract<StudioCandidate, { output: "Post"; shape: 1 }>,
    | "id"
    | "runId"
    | "version"
    | "inputDigest"
    | "dependencies"
    | "citations"
    | "shape"
    | "output"
    | "blocks"
    | "short"
  >
> = true;
const videoCandidateKeys: Expect<
  Equal<
    keyof Extract<StudioCandidate, { output: "Video"; shape: 2 }>,
    | "id"
    | "runId"
    | "version"
    | "inputDigest"
    | "dependencies"
    | "citations"
    | "shape"
    | "output"
    | "storyboard"
    | "short"
    | "shortBlocks"
    | "shortCitationOwner"
    | "sceneCitations"
    | "sceneGraphics"
  >
> = true;

// AC-4 — StudioCandidate rejects a factual block without citation references.
// @ts-expect-error A factual block names at least one citation reference.
const ungroundedBlock: StudioBlock = { kind: "factual", text: "An ungrounded claim." };
const emptyCitationBlock: StudioBlock = {
  kind: "factual",
  text: "An ungrounded claim.",
  // @ts-expect-error A factual block needs a non-empty citation list.
  citations: [],
};
// @ts-expect-error A plain block never carries citations.
const citedPlainBlock: StudioBlock = { kind: "plain", text: "Try this.", citations: ["C1"] };
const ungroundedCandidate: StudioCandidate = {
  ...candidateFields,
  shape: 2,
  output: "Post",
  // @ts-expect-error Candidate blocks cannot contain an ungrounded factual block.
  blocks: [{ kind: "factual", text: "An ungrounded claim." }],
  short: "Short copy.",
  shortBlocks: [factualBlock],
};
const ungroundedBrief: StudioCandidate = {
  ...candidateFields,
  shape: 2,
  output: "Brief",
  brief: {
    audience: "New creators",
    question: "How do I start?",
    answer: "Start with one claim.",
    example: "A synthetic example.",
    // @ts-expect-error Brief evidence is grounded like any factual block.
    evidence: [{ kind: "factual", text: "An ungrounded claim." }],
  },
};
const unknownOutput: StudioCandidate = {
  ...candidateFields,
  shape: 2,
  // @ts-expect-error Candidates exist per Brief, Post or Video output.
  output: "Audio",
  blocks: [factualBlock],
  short: "Short copy.",
};
// @ts-expect-error A Video candidate includes its five-scene storyboard.
const videoWithoutBoard: StudioCandidate = {
  ...candidateFields,
  shape: 2,
  output: "Video",
  short: "Short copy.",
  shortBlocks: [factualBlock],
  shortCitationOwner: "Post",
  sceneCitations: [["C1"], ["C1"], ["C1"], ["C1"], ["C1"]],
};
// @ts-expect-error A mapped Video candidate names the completion its short copy cites.
const videoWithoutShortOwner: StudioCandidate = {
  ...candidateFields,
  shape: 2,
  output: "Video",
  storyboard: studioBoard,
  short: "Short copy.",
  shortBlocks: [factualBlock],
  sceneCitations: [["C1"], ["C1"], ["C1"], ["C1"], ["C1"]],
};
// @ts-expect-error A Post candidate needs its short copy.
const postWithoutShort: StudioCandidate = {
  ...candidateFields,
  shape: 2,
  output: "Post",
  blocks: [factualBlock],
  shortBlocks: [factualBlock],
};

const actionRequestId = "00000000-0000-4000-8000-000000000002";
const actionFields = { requestId: actionRequestId, expectedVersion: 4 } as const;

// AC-5 — StudioAction accepts stop, resume, revise, save and approve.
const stopAction: StudioAction = { ...actionFields, kind: "stop" };
const resumeAction: StudioAction = { ...actionFields, kind: "resume" };
const resumeWithToken: StudioAction = { ...actionFields, kind: "resume", token: "fresh-token" };
const reviseAction: StudioAction = {
  ...actionFields,
  kind: "revise",
  token: "fresh-token",
  change: { text: "Slow the Hook narration.", targets: ["narration"] },
};
const saveOutput: StudioSaveAction["outputs"][number] = {
  output: "Post",
  candidateVersion: 2,
  expectedHeadId: null,
};
const saveAction: StudioAction = {
  ...actionFields,
  kind: "save",
  quotes: [{ claimId: "K1", citation: "https://example.com/a", quote: "Synthetic quote" }],
  outputs: [saveOutput],
  jobId: null,
};
const approvePostAction: StudioApproveAction = {
  ...actionFields,
  kind: "approve",
  selection: "Post",
  postRevisionId: "P1",
};
const approveVideoAction: StudioApproveAction = {
  ...actionFields,
  kind: "approve",
  selection: "Video",
  videoRevisionId: "V1",
  jobId: "J1",
};
const approveScriptOnlyAction: StudioApproveAction = {
  ...actionFields,
  kind: "approve",
  selection: "Video",
  videoRevisionId: "V1",
  jobId: null,
};
const approveBothAction: StudioApproveAction = {
  ...actionFields,
  kind: "approve",
  selection: "Both",
  postRevisionId: "P1",
  videoRevisionId: "V1",
  jobId: "J1",
};
const actionKinds: Expect<
  Equal<StudioAction["kind"], "stop" | "resume" | "revise" | "example" | "edit" | "save" | "approve">
> = true;
const editAction: StudioAction = { ...actionFields, kind: "edit", candidateId: "C1", part: "scene", index: 0, text: "Said better." };
const editDrawingAction: StudioAction = { ...actionFields, kind: "edit", candidateId: "C1", part: "drawing", index: 0, words: { title: "Title", subtitle: "", items: [] } };
// @ts-expect-error A drawing is corrected with all of its words, not one text.
const editDrawingWithText: StudioAction = { ...actionFields, kind: "edit", candidateId: "C1", part: "drawing", index: 0, text: "Title" };
// @ts-expect-error A correction names the paragraph or scene it replaces.
const editWithoutPlace: StudioAction = { ...actionFields, kind: "edit", candidateId: "C1", text: "Said better." };

// AC-5 — StudioAction requires precise version targets for approval.
// @ts-expect-error Approval names the exact saved Post revision id.
const approvePostWithoutRevision: StudioAction = {
  ...actionFields,
  kind: "approve",
  selection: "Post",
};
const approvePostNullRevision: StudioAction = {
  ...actionFields,
  kind: "approve",
  selection: "Post",
  // @ts-expect-error Approval names a saved revision, never null.
  postRevisionId: null,
};
const approvePostWithVideo: StudioAction = {
  ...actionFields,
  kind: "approve",
  selection: "Post",
  postRevisionId: "P1",
  // @ts-expect-error A Post-only approval names no saved Video head.
  videoRevisionId: "V1",
};
// @ts-expect-error A Video approval names the saved script and ready job explicitly.
const approveVideoWithoutJob: StudioAction = {
  ...actionFields,
  kind: "approve",
  selection: "Video",
  videoRevisionId: "V1",
};
const approveVideoWithPost: StudioAction = {
  ...actionFields,
  kind: "approve",
  selection: "Video",
  videoRevisionId: "V1",
  jobId: "J1",
  // @ts-expect-error A Video-only approval names no saved Post head.
  postRevisionId: "P1",
};
// @ts-expect-error A combined approval names both saved heads and the ready job.
const approveBothWithoutVideo: StudioAction = {
  ...actionFields,
  kind: "approve",
  selection: "Both",
  postRevisionId: "P1",
  jobId: "J1",
};
// @ts-expect-error An approval names the run version it was decided against.
const approveWithoutVersion: StudioAction = {
  requestId: actionRequestId,
  kind: "approve",
  selection: "Post",
  postRevisionId: "P1",
};
const approveStringVersion: StudioAction = {
  ...actionFields,
  // @ts-expect-error The expected run version is a number, never text.
  expectedVersion: "4",
  kind: "approve",
  selection: "Post",
  postRevisionId: "P1",
};

// AC-5 — remaining action kinds reject missing consent, versions or targets.
// @ts-expect-error A revise action carries fresh consent from a new preparation.
const reviseWithoutToken: StudioAction = {
  ...actionFields,
  kind: "revise",
  change: { text: "Slow the Hook.", targets: ["narration"] },
};
// A revise action names only validated change targets.
const reviseUnknownTarget: StudioAction = {
  ...actionFields,
  kind: "revise",
  token: "fresh-token",
  // @ts-expect-error Free text may only target validated change targets.
  change: { text: "Publish everywhere.", targets: ["publication"] },
};
// @ts-expect-error Save selections name the saved head each draft follows.
const saveOutputWithoutHead: StudioSaveAction["outputs"][number] = {
  output: "Post",
  candidateVersion: 1,
};
// Save selections are Post or Video drafts.
const saveBriefOutput: StudioSaveAction["outputs"][number] = {
  // @ts-expect-error Save selections are Post or Video drafts.
  output: "Brief",
  candidateVersion: 1,
  expectedHeadId: null,
};

const unknownActionKind: StudioAction = {
  ...actionFields,
  // @ts-expect-error Publishing is never a review action; approval stays explicit.
  kind: "publish",
};

const audioHook: StudioAudioDescriptor = {
  inputId: "A1",
  beat: "Hook",
  mime: "audio/flac",
  bytes: 2048,
};
const audioSetup: StudioAudioDescriptor = { ...audioHook, inputId: "A2", beat: "Setup" };
const audioChange: StudioAudioDescriptor = { ...audioHook, inputId: "A3", beat: "Change" };
const audioResult: StudioAudioDescriptor = { ...audioHook, inputId: "A4", beat: "Result" };
const audioTakeaway: StudioAudioDescriptor = { ...audioHook, inputId: "A5", beat: "Takeaway" };
const cover: StudioCover = { title: "Synthetic title", subtitle: "Try one grounded claim.", style: "Color" };
const renderPayload: StudioRenderPayload = {
  board: studioBoard,
  audio: [audioHook, audioSetup, audioChange, audioResult, audioTakeaway],
  visuals: ["V1", "V2", "V3", "V4", "V5"],
  cover,
};
const alignmentPayload: StudioAlignmentPayload = {
  line: "Try this.",
  aliases: [{ word: "Veyra", say: "Vay-rah" }],
  maxCues: 12,
  fps: 30,
};
const alias: StudioPronunciationAlias = { word: "Veyra", say: "Vay-rah" };
const visualAsset: StudioVisualAsset = {
  inputId: "V1",
  mime: "video/mp4",
  bytes: 4096,
  rights: "Original work",
};
const jobInputs: StudioJobInput[] = [
  { source: "take", id: "A1", mime: "audio/flac", bytes: 2048, base64: "ZkxBQw==" },
  { source: "clip", id: "V1", mime: "video/mp4", bytes: 4096, base64: "AAAAIGZ0eXA=" },
];
const jobFields = {
  version: 1,
  jobId: "J",
  leaseId: "L",
  inputDigest: "sha256:def",
  inputs: jobInputs,
} as const;

// AC-6 — StudioJob accepts one typed payload per worker step.
const renderJob: StudioJob = { ...jobFields, step: "render", scene: null, payload: renderPayload };
const narrationJob: StudioJob = {
  ...jobFields,
  step: "narration",
  scene: "Hook",
  payload: { line: "Try this.", voice: "Puck", speed: 95, seed: 42 },
};
const visualsPayload: StudioVisualsPayload = {
  style: "Documentary",
  scene: studioBoard.scenes[0],
  asset: visualAsset,
  label: "Hook illustration",
};
const visualsJob: StudioJob = {
  ...jobFields,
  step: "visuals",
  scene: "Hook",
  payload: visualsPayload,
};
const alignmentJob: StudioJob = {
  ...jobFields,
  step: "alignment",
  scene: "Hook",
  payload: alignmentPayload,
};
const jobSteps: Expect<
  Equal<StudioJobStep, "narration" | "visuals" | "alignment" | "render">
> = true;
const jobStep: Expect<
  Equal<StudioJob["step"], "narration" | "visuals" | "alignment" | "render">
> = true;
const renderScene: Expect<Equal<Extract<StudioJob, { step: "render" }>["scene"], null>> = true;

// AC-6 — StudioJob rejects a render payload missing its audio descriptors.
const { audio: _audio, ...renderPayloadWithoutAudio } = renderPayload;
// @ts-expect-error A render payload names its five audio descriptors.
const missingAudioPayload: StudioRenderPayload = renderPayloadWithoutAudio;
const missingAudioJob: StudioJob = {
  ...jobFields,
  step: "render",
  scene: null,
  // @ts-expect-error A render job cannot omit its audio descriptors.
  payload: { board: studioBoard, visuals: ["V1", "V2", "V3", "V4", "V5"], cover },
};
const emptyAudioPayload: StudioRenderPayload = {
  ...renderPayload,
  // @ts-expect-error Five ordered beats need five audio descriptors.
  audio: [],
};
const shortAudioPayload: StudioRenderPayload = {
  ...renderPayload,
  // @ts-expect-error Four descriptors leave the Takeaway take unstated.
  audio: [audioHook, audioSetup, audioChange, audioResult],
};
const wavAudioPayload: StudioRenderPayload = {
  ...renderPayload,
  audio: [
    // @ts-expect-error A render audio descriptor is an audio/flac take.
    { inputId: "A1", beat: "Hook", mime: "audio/wav", bytes: 2048 },
    audioSetup,
    audioChange,
    audioResult,
    audioTakeaway,
  ],
};
const renderJobWithEmptyAudio: StudioJob = {
  ...jobFields,
  step: "render",
  scene: null,
  payload: emptyAudioPayload,
};

// AC-6 — StudioJob rejects unsupported versions, scenes and omitted payloads.
// @ts-expect-error Studio job exchange version is fixed at 1.
const versionTwoJob: StudioJob = { ...renderJob, version: 2 };
const renderJobWithScene = { ...jobFields, step: "render", scene: "Hook", payload: renderPayload };
// @ts-expect-error A render covers the whole board, never one scene.
const renderJobWithNamedScene: StudioJob = renderJobWithScene;
// @ts-expect-error Every job carries its typed payload.
const jobWithoutPayload: StudioJob = { ...jobFields, step: "narration", scene: "Hook" };
const rawJobInput: StudioJobInput = {
  source: "clip",
  id: "V1",
  mime: "video/mp4",
  bytes: 4096,
  // @ts-expect-error Input bytes travel as canonical base64, not raw bytes.
  base64: new Uint8Array([1]),
};
const unknownSourceInput = { source: "url", id: "V1", mime: "video/mp4", bytes: 4096, base64: "AAAA" };
// @ts-expect-error Studio inputs are frozen media, takes or clips only.
const urlJobInput: StudioJobInput = unknownSourceInput;

// AC-6 — worker payloads stay bounded to the documented limits.
// @ts-expect-error Cues are rounded to 30 fps.
const offRateAlignment: StudioAlignmentPayload = { ...alignmentPayload, fps: 25 };
// @ts-expect-error At most twelve cues are emitted per scene.
const crowdedAlignment: StudioAlignmentPayload = { ...alignmentPayload, maxCues: 13 };
const narrationPayload: StudioNarrationPayload = {
  line: "Try this.",
  voice: "Puck",
  speed: 95,
  seed: 42,
};
const unknownVoiceFields = { ...narrationPayload, voice: "Sage" };
// @ts-expect-error Voice is one of the seven local approved presets.
const unknownVoicePayload: StudioNarrationPayload = unknownVoiceFields;

const leaseFields = { version: 1, jobId: "J", leaseId: "L", inputDigest: "sha256:def" } as const;
const lease: StudioJobLease = { ...leaseFields, step: "render" };
const renew: StudioJobRenew = lease;
// @ts-expect-error Renew keeps the exchange version at 1.
const versionTwoRenew: StudioJobRenew = { ...lease, version: 2 };

const capabilities: StudioWorkerCapabilities = {
  voice: true,
  aligner: true,
  graphics: true,
  ffmpeg: true,
};
const heartbeat: StudioWorkerHeartbeat = { version: 1, workerId: "W", capabilities };
const graphicsOnlyHeartbeat: StudioWorkerHeartbeat = {
  version: 1,
  workerId: "W",
  capabilities: { graphics: true },
};
const unavailableVoiceCapabilities = { graphics: true, voice: false };
const unavailableVoiceHeartbeat: StudioWorkerHeartbeat = {
  version: 1,
  workerId: "W",
  // @ts-expect-error Unavailable capabilities are omitted, never reported false.
  capabilities: unavailableVoiceCapabilities,
};
// @ts-expect-error Heartbeat exchange version is fixed at 1.
const versionTwoHeartbeat: StudioWorkerHeartbeat = { ...heartbeat, version: 2 };

const cue: StudioCue = { start: 0, end: 1.5, text: "Try this." };
const renderResult: StudioRenderResult = {
  mp4: "AAAAIGZ0eXA=",
  vtt: "V0VCVlRUCg==",
  srt: "MS4K",
  cover: "iVBORw0KGgo=",
};
// @ts-expect-error A render result never arrives as a partial render.
const partialRenderResult: StudioRenderResult = {
  mp4: "AAAAIGZ0eXA=",
  vtt: "V0VCVlRUCg==",
  srt: "MS4K",
};
const narrationResult: StudioNarrationResult = { audio: "ZkxBQw==" };
const visualsResult: StudioVisualsResult = { clip: "AAAAIGZ0eXA=" };
const renderFinish: StudioJobFinish = { ...leaseFields, step: "render", result: renderResult };
const narrationFinish: StudioJobFinish = {
  ...leaseFields,
  step: "narration",
  result: narrationResult,
};
const visualsFinish: StudioJobFinish = { ...leaseFields, step: "visuals", result: visualsResult };
const alignmentFinish: StudioJobFinish = {
  ...leaseFields,
  step: "alignment",
  result: { cues: [cue], seconds: 2 },
};
const failure: StudioJobFailure = "needs-media";
const failureFinish: StudioJobFinish = { ...leaseFields, step: "render", error: failure };
const misheardFinish: StudioJobFinish = { ...leaseFields, step: "alignment", error: "speech", misheard: 5 };
const misheardRenderFields = { ...leaseFields, step: "render", error: "worker", misheard: 5 } as const;
// @ts-expect-error Only a failed speech check names a misheard word.
const misheardRender: StudioJobFinish = misheardRenderFields;
const mixedFinishFields = { ...leaseFields, step: "render", result: renderResult, error: "worker" };
// @ts-expect-error A finish reports either a result or a failure, never both.
const mixedFinish: StudioJobFinish = mixedFinishFields;
const unknownFailureFields = { ...leaseFields, step: "render", error: "codec" };
// @ts-expect-error Only documented sanitized failure codes are reported.
const unknownFailureFinish: StudioJobFinish = unknownFailureFields;
// @ts-expect-error A finish names the lease it was claimed with.
const finishWithoutLease: StudioJobFinish = {
  version: 1,
  jobId: "J",
  step: "render",
  inputDigest: "sha256:def",
  result: renderResult,
};

const packageSelection: Expect<
  Equal<StudioPackageSelection, "Post" | "Video" | "Both">
> = true;

// AC-7 — StudioPackage permits a Post-only selection.
const postPackage: StudioPackage = {
  selection: "Post",
  expectedVersion: 5,
  postRevisionId: "P1",
};
const postPackageSelection: Expect<Equal<StudioPackage["selection"], "Post" | "Video" | "Both">> =
  true;
const videoPackage: StudioPackage = {
  selection: "Video",
  expectedVersion: 5,
  videoRevisionId: "V1",
  jobId: "J1",
};
const bothPackage: StudioPackage = {
  selection: "Both",
  expectedVersion: 5,
  postRevisionId: "P1",
  videoRevisionId: "V1",
  jobId: "J1",
};

// AC-7 — StudioPackage rejects stale or extra selections.
// @ts-expect-error A Post-only package carries no Video selection.
const postPackageWithVideo: StudioPackage = {
  selection: "Post",
  expectedVersion: 5,
  postRevisionId: "P1",
  videoRevisionId: "V1",
};
// @ts-expect-error A Post-only package names no ready render job.
const postPackageWithJob: StudioPackage = {
  selection: "Post",
  expectedVersion: 5,
  postRevisionId: "P1",
  jobId: "J1",
};
// @ts-expect-error A Video package names its saved Video revision and ready job.
const videoPackageWithoutJob: StudioPackage = {
  selection: "Video",
  expectedVersion: 5,
  videoRevisionId: "V1",
};
// @ts-expect-error A Video-only package carries no Post revision id.
const videoPackageWithPost: StudioPackage = {
  selection: "Video",
  expectedVersion: 5,
  videoRevisionId: "V1",
  jobId: "J1",
  postRevisionId: "P1",
};
// @ts-expect-error A combined ZIP requires both saved heads and the ready job.
const bothPackageWithoutPost: StudioPackage = {
  selection: "Both",
  expectedVersion: 5,
  videoRevisionId: "V1",
  jobId: "J1",
};
const unknownPackageSelection: StudioPackage = {
  // @ts-expect-error Package selection is Post, Video or Both.
  selection: "Audio",
  expectedVersion: 5,
  postRevisionId: "P1",
};
// @ts-expect-error A package request names the run version it was decided against.
const packageWithoutVersion: StudioPackage = {
  selection: "Post",
  postRevisionId: "P1",
};

void [
  prompt,
  excerpt,
  preferences,
  nextAction,
  blocker,
  outgoing,
  disclosure,
  limits,
  change,
  changePreview,
  prepare,
  prepareResult,
  prepareKeys,
  disclosureKeys,
  limitKeys,
  setupPrepare,
  revisionPrepare,
  missingDisclosure,
  missingLimits,
  missingDestination,
  unlimitedDisclosure,
  longerResponses,
  broaderScope,
  undeclaredInput,
  overExcerpts,
  longExcerpt,
  longPreview,
  longConsent,
  overCompletions,
  hugeBoard,
  badPrompt,
  excerptWithoutText,
  leakedPreference,
  unknownAction,
  unknownTarget,
  startRequestId,
  start,
  startKeys,
  startConsent,
  missingConsent,
  falseConsent,
  textConsent,
  startWithoutToken,
  startWithoutRequestId,
  stageFields,
  pendingStage,
  runningStage,
  doneStage,
  skippedStage,
  blockedStage,
  failedStage,
  stageStates,
  stageKeys,
  blockedStageFields,
  blockedWithoutReason,
  blockedWithNullReason,
  failedWithoutReason,
  doneWithReason,
  usage,
  eligibility,
  postFile,
  traversalFile,
  badFileMime,
  waitingWorker,
  offlineWorker,
  runView,
  runViewResult,
  runStatuses,
  runViewKeys,
  unknownStatusView,
  blockedRunFields,
  runWithUnreasonedBlock,
  postOnlyView,
  studioBoard,
  citation,
  citationKeys,
  factualBlock,
  plainBlock,
  blockKeys,
  citationRefs,
  emptyRefs,
  candidateFields,
  briefCandidate,
  postCandidate,
  videoCandidate,
  candidates,
  briefCandidateKeys,
  postCandidateKeys,
  legacyPostCandidate,
  legacyPostCandidateKeys,
  videoCandidateKeys,
  videoWithoutShortOwner,
  ungroundedBlock,
  emptyCitationBlock,
  citedPlainBlock,
  ungroundedCandidate,
  ungroundedBrief,
  unknownOutput,
  videoWithoutBoard,
  postWithoutShort,
  actionRequestId,
  actionFields,
  stopAction,
  editAction,
  editWithoutPlace,
  editDrawingAction,
  editDrawingWithText,
  resumeAction,
  resumeWithToken,
  reviseAction,
  saveOutput,
  saveAction,
  approvePostAction,
  approveVideoAction,
  approveScriptOnlyAction,
  approveBothAction,
  actionKinds,
  approvePostWithoutRevision,
  approvePostNullRevision,
  approvePostWithVideo,
  approveVideoWithoutJob,
  approveVideoWithPost,
  approveBothWithoutVideo,
  approveWithoutVersion,
  approveStringVersion,
  reviseWithoutToken,
  reviseUnknownTarget,
  saveOutputWithoutHead,
  saveBriefOutput,
  unknownActionKind,
  audioHook,
  audioSetup,
  audioChange,
  audioResult,
  audioTakeaway,
  cover,
  renderPayload,
  alignmentPayload,
  alias,
  visualAsset,
  jobInputs,
  jobFields,
  renderJob,
  narrationJob,
  visualsPayload,
  visualsJob,
  alignmentJob,
  jobSteps,
  jobStep,
  renderScene,
  missingAudioPayload,
  missingAudioJob,
  emptyAudioPayload,
  shortAudioPayload,
  wavAudioPayload,
  renderJobWithEmptyAudio,
  versionTwoJob,
  renderJobWithScene,
  renderJobWithNamedScene,
  jobWithoutPayload,
  rawJobInput,
  unknownSourceInput,
  urlJobInput,
  offRateAlignment,
  crowdedAlignment,
  narrationPayload,
  unknownVoiceFields,
  unknownVoicePayload,
  leaseFields,
  lease,
  renew,
  versionTwoRenew,
  capabilities,
  heartbeat,
  graphicsOnlyHeartbeat,
  unavailableVoiceCapabilities,
  unavailableVoiceHeartbeat,
  versionTwoHeartbeat,
  cue,
  renderResult,
  partialRenderResult,
  narrationResult,
  visualsResult,
  renderFinish,
  narrationFinish,
  visualsFinish,
  alignmentFinish,
  failure,
  failureFinish,
  misheardFinish,
  misheardRender,
  mixedFinishFields,
  mixedFinish,
  unknownFailureFields,
  unknownFailureFinish,
  finishWithoutLease,
  packageSelection,
  postPackage,
  postPackageSelection,
  videoPackage,
  bothPackage,
  postPackageWithVideo,
  postPackageWithJob,
  videoPackageWithoutJob,
  videoPackageWithPost,
  bothPackageWithoutPost,
  unknownPackageSelection,
  packageWithoutVersion,
];
