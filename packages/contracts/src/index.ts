export type Format = "Post" | "Video" | "Both";
export type Style = "Color" | "Simple" | "Documentary";
export interface TopicInput {
  title: string;
  format: Format;
  style?: Style;
}
export interface Topic extends TopicInput {
  id: string;
}
export interface Result<T> {
  ret: number;
  data: T;
}

export interface AiPair {
  provider: string;
  modelId: string;
}

export interface AiDraftPostInput extends AiPair {
  topicId: string;
  snapshotId: string;
  prompt: string;
}

export interface AiDraftPost {
  text: string;
}

export interface AiOptions {
  pairs: AiPair[];
  prompt: "Reply with OK";
}

export interface AiTestInput extends AiPair {
  prompt: "Reply with OK";
}

export interface AiSuggestionInput extends AiPair {
  kind: "topic" | "source" | "claim";
  query: string;
  prompt: string;
}

export interface AiSuggestions {
  items: string[];
}

export interface AiTestResult {
  connected: true;
}

export interface SourceInput {
  kind: "url" | "citation";
  value: string;
}
export interface ResearchSource extends SourceInput {
  id: string;
}
export interface ClaimInput {
  sourceId: string;
  text: string;
}
export interface ClaimUpdate {
  status: "open" | "verified" | "disputed";
}
export interface Claim extends ClaimInput, ClaimUpdate {
  id: string;
}
export interface Research {
  sources: ResearchSource[];
  claims: Claim[];
}

export interface BriefEvidence {
  claimId: string;
  text: string;
  sourceId: string;
  kind: ResearchSource["kind"];
  value: string;
}

export interface BriefSnapshot {
  id: string;
  topicId: string;
  version: number;
  direction: string;
  evidence: BriefEvidence[];
}

export interface BriefHistoryEntry {
  snapshot: BriefSnapshot;
  needsReview: boolean;
}

export interface BriefView {
  previewToken: string;
  verified: BriefEvidence[];
  openCount: number;
  disputedCount: number;
  history: BriefHistoryEntry[];
}

export interface FreezeBriefInput {
  direction: string;
  previewToken: string;
}

export type OutputKind = "Post" | "Video";

export type EditorialState =
  | { status: "In review"; note?: never }
  | { status: "Approved"; note?: never }
  | { status: "Changes requested"; note: string };

export type DecisionInput = { revisionId: string } & EditorialState;

export interface SaveRevisionInput {
  snapshotId: string;
  expectedHeadId: string | null;
  text: string;
}

export interface OutputRevision {
  id: string;
  topicId: string;
  snapshotId: string;
  kind: OutputKind;
  version: number;
  text: string;
}

export interface RevisionEntry {
  revision: OutputRevision;
  briefVersion: number;
  needsReview: boolean;
  editorial?: EditorialState;
}

export interface RevisionView {
  topicId: string;
  kind: OutputKind;
  history: RevisionEntry[];
  choices: Array<{ snapshotId: string; briefVersion: number }>;
}

export interface MediaImport {
  name: string;
  mime: "image/png" | "image/jpeg" | "audio/wav" | "video/mp4";
  base64: string;
  approved: true;
  rights: string;
}

/** The metadata every uploaded asset carries, whatever its type. */
interface MediaAssetMetadata {
  id: string;
  name: string;
  mime: MediaImport["mime"];
  size: number;
  rights: string;
}

/** The MIME types an uploaded still or audio import keeps; none are derived. */
export type ImportedMediaMime = "image/png" | "image/jpeg" | "audio/wav";

/**
 * One stored asset. Generated provenance belongs to a derived MP4 clip only:
 * no imported still, WAV or ordinary footage may claim a motion job made it.
 */
export type MediaAsset =
  | (MediaAssetMetadata & { mime: "video/mp4"; generated?: MotionProvenance })
  | (MediaAssetMetadata & { mime: ImportedMediaMime; generated?: never });

export interface MediaSelection {
  slot: "Hook" | "Setup" | "Change" | "Result" | "Takeaway" | "Audio";
  assetId: string | null;
}

export interface MediaView {
  revisionId: string;
  assets: MediaAsset[];
  slots: Record<MediaSelection["slot"], string | null>;
}

/** Frozen confirmed media assignments used to prepare a saved Video revision. */
export interface RenderSlots {
  Hook: string;
  Setup: string;
  Change: string;
  Result: string;
  Takeaway: string;
  Audio: string | null;
}

export interface QueueRender {
  slots: RenderSlots;
}

export interface RenderReceipt {
  version: 1;
  jobId: string;
}

interface RenderJobBase {
  id: string;
  topicId: string;
  revisionId: string;
  slots: RenderSlots;
}

/** Public lifecycle state; worker lease credentials are intentionally excluded. */
export type RenderJob =
  | (RenderJobBase & { state: "queued"; progress: 0; receipt: null })
  | (RenderJobBase & { state: "running" | "interrupted"; progress: 0 | 50; receipt: null })
  | (RenderJobBase & { state: "prepared"; progress: 100; receipt: RenderReceipt });

export interface RenderClaim {
  version: 1;
  id: string;
  topicId: string;
  revisionId: string;
  slots: RenderSlots;
  lease: string;
}

export interface RenderReport {
  lease: string;
  progress: 50 | 100;
}

export type NarrationBeat = "Hook" | "Setup" | "Change" | "Result" | "Takeaway";

export type NarrationTarget = NarrationBeat | "Continuous";
export type NarrationVoice = "River" | "Cedar" | "A3" | "C3" | "D" | "Puck" | "Heart";

export type NarrationState = "queued" | "running" | "interrupted" | "ready" | "failed";

export interface QueueTake {
  id: string;
  beat: NarrationTarget;
  line: string;
  voice: NarrationVoice;
  /** Percent of preset tempo, 75–125. Omitted at 100. */
  speed?: number;
  seed: number;
}

/** Public take lifecycle state; the worker lease is intentionally excluded. */
export interface NarrationTake {
  id: string;
  revisionId: string;
  beat: NarrationTarget;
  voice: NarrationVoice;
  /** Percent of preset tempo, 75–125. Omitted at 100. */
  speed?: number;
  seed: number;
  state: NarrationState;
}

export interface NarrationView {
  takes: NarrationTake[];
  selected: Record<NarrationBeat, string | null>;
}

export interface SelectTake {
  beat: NarrationBeat;
  takeId: string;
  expected: string | null;
}

export interface TakeClaim {
  version: 1;
  id: string;
  lease: string;
  line: string;
  voice: NarrationVoice;
  /** Percent of preset tempo, 75–125. Omitted at 100. */
  speed?: number;
  seed: number;
}

export interface FinishTake {
  lease: string;
  audio: string | null;
}

/** Five ordered slots, Hook through Takeaway. */
export type PreviewSlots<T> = [T, T, T, T, T];

/** Ordered visual assignments; null where a style leaves a slot empty. */
export type PreviewVisualIds = PreviewSlots<string | null>;

/** One narration take per beat; every beat of a narration preview must speak. */
export type PreviewNarrationTakeIds = PreviewSlots<string>;

/** The selected narration take per beat; null where a beat has no choice yet. */
export type PreviewSelectedTakeIds = PreviewSlots<string | null>;

/** The MIME types a confirmed visual slot can carry. */
export type PreviewVisualMime = "image/png" | "image/jpeg" | "video/mp4";

/** Parallel MIME slots for PreviewVisualIds; null where the visual slot is empty. */
export type PreviewVisualMimes = PreviewSlots<PreviewVisualMime | null>;

/** The MIME types an uploaded media asset can carry into a preview. */
export type PreviewMediaMime = "image/png" | "image/jpeg" | "audio/wav" | "video/mp4";

/** The MIME types one frozen preview input descriptor can carry. */
export type PreviewInputMime = PreviewMediaMime | "audio/flac";

/** Why a preview failed, kept sanitized in every public status. */
export type PreviewErrorCode = "media" | "duration" | "limit" | "tooling" | "worker";

/** The soundtrack a preview request names; silent mode is never implicit. */
export type PreviewSoundtrack =
  | { kind: "silent" }
  | { kind: "wav"; assetId: string }
  | { kind: "narration"; takeIds: PreviewNarrationTakeIds };

/** The exact body of one preview queue request for a saved Video revision. */
export interface QueuePreview {
  requestId: string;
  visuals: PreviewVisualIds;
  soundtrack: PreviewSoundtrack;
}

interface PreviewJobBase {
  id: string;
  topicId: string;
  revisionId: string;
  visuals: PreviewVisualIds;
  soundtrack: PreviewSoundtrack;
}

/** Public preview lifecycle state; the worker lease is intentionally excluded. */
export type PreviewJob =
  | (PreviewJobBase & { state: "queued" | "running" | "interrupted" | "ready"; error: null })
  | (PreviewJobBase & { state: "failed"; error: PreviewErrorCode });

/** Confirmed preview inputs beside the latest job of one saved Video revision. */
export interface PreviewView {
  visuals: PreviewVisualIds;
  visualMimes: PreviewVisualMimes;
  audioId: string | null;
  selected: PreviewSelectedTakeIds;
  latest: PreviewJob | null;
  lastReady: PreviewJob | null;
}

/** One scene of the frozen VeyraStoryboard/1 board a preview worker renders. */
export interface PreviewBoardScene {
  seconds: number;
  line: string;
  caption: string;
  note: string;
}

/** The decoded VeyraStoryboard/1 board: its style and five ordered scenes. */
export interface PreviewBoard {
  style: Style;
  scenes: PreviewSlots<PreviewBoardScene>;
}

/**
 * One frozen input a claimed worker downloads before rendering. Media sources
 * carry uploaded asset bytes; take sources carry a ready narration recording.
 */
export type PreviewInputDescriptor =
  | { source: "media"; id: string; mime: PreviewMediaMime; bytes: number }
  | { source: "take"; id: string; mime: "audio/flac"; bytes: number };

/** The version 1 lease manifest a claimed preview worker renders from. */
export interface PreviewClaim {
  version: 1;
  id: string;
  topicId: string;
  revisionId: string;
  lease: string;
  board: PreviewBoard;
  visuals: PreviewVisualIds;
  soundtrack: PreviewSoundtrack;
  inputs: PreviewInputDescriptor[];
}

/** The exact finish body: a leased failure code or the validated artifact pair. */
export type PreviewFinish =
  | { lease: string; error: PreviewErrorCode; mp4?: never; vtt?: never }
  | { lease: string; mp4: string; vtt: string; error?: never };

/** Why a ready cut is unavailable; the first applicable code is reported. */
export type CutBlocker = "archived" | "superseded" | "evidence" | "script" | "inputs" | "artifacts";

/**
 * The exact body of one cut review decision. Approval accepts the cut as it
 * stands; changes requested tie a trimmed note to one playback position.
 */
export type CutDecision =
  | { status: "Approved"; note?: never; positionMs?: never }
  | { status: "Changes requested"; note: string; positionMs: number };

/** One ready cut's current eligibility beside its recorded decision, if any. */
export interface CutReview {
  topicId: string;
  revisionId: string;
  jobId: string;
  decision: CutDecision | null;
  canDecide: boolean;
  canExport: boolean;
  blockedBy: CutBlocker | null;
}

/** The five visual beats a generated motion clip can replace. */
export type MotionBeat = "Hook" | "Setup" | "Change" | "Result" | "Takeaway";

/** The only Wan image-to-video workflow version a motion job may request. */
export type MotionWorkflow = "wan22-i2v-v1";

/**
 * Where a generated clip came from: the job that produced it, the still it
 * animated, the one revision and beat that own it, and the pinned workflow.
 */
export interface MotionProvenance {
  jobId: string;
  sourceAssetId: string;
  revisionId: string;
  beat: MotionBeat;
  workflow: MotionWorkflow;
}

/**
 * The exact body of one motion queue request for a confirmed still on a saved
 * Video beat. Consent is the literal true: it is never inferred from an import.
 */
export interface QueueMotion {
  requestId: string;
  beat: MotionBeat;
  sourceAssetId: string;
  direction: string;
  seed: number;
  workflow: MotionWorkflow;
  allowTransfer: true;
}

/** The lifecycle of one deliberate motion attempt; claims stay private. */
export type MotionState = "queued" | "running" | "interrupted" | "failed" | "ready";

/**
 * One motion attempt's public metadata. The promoted asset ID stays null until
 * the creator first uses the clip and is kept after a restore.
 */
export interface MotionJob {
  id: string;
  revisionId: string;
  beat: MotionBeat;
  sourceAssetId: string;
  direction: string;
  seed: number;
  workflow: MotionWorkflow;
  state: MotionState;
  assetId: string | null;
}

/** One saved Video revision's motion attempts, oldest first. */
export interface MotionView {
  revisionId: string;
  jobs: MotionJob[];
}

/** Choosing the clip or restoring the still, guarded by the displayed slot. */
export interface MotionChoice {
  action: "use" | "restore";
  expectedAssetId: string;
}

/** The still formats a motion job can animate; footage and audio never are. */
export type MotionImageMime = "image/png" | "image/jpeg";

/** The one bounded still a claimed worker animates, as canonical base64. */
export interface MotionClaimImage {
  mime: MotionImageMime;
  base64: string;
}

/** The version 1 lease a claimed motion worker renders from; null when idle. */
export interface MotionClaim {
  version: 1;
  id: string;
  lease: string;
  workflow: MotionWorkflow;
  direction: string;
  seed: number;
  image: MotionClaimImage;
}

/** The exact finish body: clip bytes as base64 or null for a known failure. */
export interface MotionFinish {
  lease: string;
  clipBase64: string | null;
}
