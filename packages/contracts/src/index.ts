export type Format = "Post" | "Video" | "Both";
export type Style = "Color" | "Simple" | "Documentary";
export interface TopicInput {
  title: string;
  format: Format;
  style?: Style;
  /** The brand whose voice the next draft run follows. Absent without one. */
  brandId?: string;
}

/** Writing guidance for one brand. It never holds an account, a key or a fact. */
export interface BrandGuide {
  voice: string;
  readers: string;
  /** Style only. Nothing in them counts as a source. */
  examples: string[];
  avoidWords: string[];
  avoidTopics: string;
  /** Usual hashtags for social posts. Absent without any; drafts never use them. */
  hashtags?: string[];
}
/** The name is fixed once created. */
export interface BrandInput extends BrandGuide {
  name: string;
}
export interface BrandProfile extends BrandInput {
  id: string;
  revision: number;
}
export interface Brand extends BrandProfile {
  /** Topics that use it, archived ones included. */
  topics: number;
}
/** Names the revision it was based on; an older one is refused. */
export interface BrandUpdate extends BrandGuide {
  revision: number;
}

export interface Topic extends TopicInput {
  id: string;
}
export interface Result<T> {
  ret: number;
  data: T;
}

/** Why Veyra holds back although a brand is on: no answers, or another model than agreed. */
export type AutomationPause = "unanswered" | "changed";
/** What a creator agrees to before a brand may draft by itself. */
export interface AutomationTerms {
  /** Null while no model is configured. Nothing can be turned on then. */
  provider: AiPair | null;
  inputs: StudioOutgoingInput[];
  /** The instructions of one run, with a placeholder for the topic. */
  prompts: StudioPrompt[];
  /** The most AI requests one draft may use. */
  completions: number;
}
/** The agreement exactly as shown. Refused when the terms changed meanwhile. */
export interface AutomationInput {
  confirmed: true;
  /** Drafts a day, 1 to 10. */
  perDay: number;
  /** The last day, as YYYY-MM-DD in Malaysia. At most 90 days ahead. */
  until: string;
  provider: AiPair;
  inputs: StudioOutgoingInput[];
}
/** One brand that is not off. */
export interface BrandAutomation {
  brandId: string;
  state: "on" | "paused" | "ended";
  pause: AutomationPause | null;
  perDay: number;
  until: string;
  confirmedAt: string;
  provider: AiPair;
  /** Drafts started today, and the AI requests of the drafts started today and in 30 days. */
  today: number;
  requestsToday: number;
  requestsMonth: number;
  /** Present while approved Posts of this brand are prepared for Social. */
  reminders?: true;
}
/** Where the prepared posts of one topic stand, as its Post page shows it. */
export interface TopicReminders {
  /** Whether an approval now leads to prepared posts, and for how many accounts. */
  accounts: number;
  skipped: boolean;
  /** Null before an approval. "waiting" can still be skipped. */
  state: "waiting" | "sent" | null;
}
/** Numbers only. This is read without the social owner key. */
export interface RemindersWaiting {
  due: number;
  drafts: number;
  failed: number;
}
/** What a picked topic waits for. */
export type PickWait = "off" | "paused" | "ended" | "source" | "limit" | "full" | "turn";
export interface TopicPick {
  /** False once the topic has a run or saved work, or has no brand. */
  available: boolean;
  picked: boolean;
  waits: PickWait | null;
}

/** Short Telegram messages about work that waits. They never name a topic or a brand. */
export interface TelegramNotices {
  /** "unset" until the server has a bot token and a chat. */
  state: "unset" | "off" | "on";
  /** Why the last message did not arrive. Null while all is well. */
  problem: TelegramProblem | null;
  /** What a message looks like. */
  example: string;
}
/** "refused" needs the creator. "unreachable" is tried again. */
export type TelegramProblem = "refused" | "unreachable";
export interface TelegramTest {
  sent: boolean;
  problem: TelegramProblem | null;
  notices: TelegramNotices;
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

/** Library hints only. Actions revalidate the saved revision independently. */
export interface TopicProgress {
  id: string;
  hasSource: boolean;
  verified: boolean;
  brief: number | null;
  Post: OutputProgress | null;
  Video: OutputProgress | null;
  /** The topic's current draft run. Absent without one. */
  run?: RunProgress;
  /** Claims nobody decided on yet. Absent at zero. */
  openClaims?: number;
}

/** Where a draft run stands, without its text. The run itself has the details. */
export interface RunProgress {
  status: StudioRunStatus;
  /** The run holds a drafted Post or Video script. It may not be saved yet. */
  post: boolean;
  video: boolean;
  /** It waits for the creator to accept its example. */
  example?: true;
  /** Other work was saved since, so its drafts cannot be saved as they are. */
  held?: true;
  /** Opaque. Differs once the run changed. */
  mark?: string;
  /** Veyra started it under a standing consent. */
  auto?: true;
}
export interface OutputProgress {
  storyboard?: boolean;
  previewReady?: boolean;
  /** The newest finished render and its decision, for a storyboard only. */
  cut?: { id: string; status: "Approved" | "Changes requested" | null };
  version: number;
  status: EditorialState["status"] | "Draft";
  needsReview: boolean;
}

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

/** Versioned, worker-owned graphs with the same clip and claim format. */
export type MotionWorkflow = "wan22-i2v-v1" | "wan22-5b-shift5-v1" | "wan22-a14b-v1";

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

/** The outputs one guided run can present before any promotion. */
export type StudioOutput = "Brief" | "Post" | "Video";

/** The ordered stages a guided run reports; Post skips the media stages. */
export type StudioStageKey =
  | "evidence"
  | "brief"
  | "post"
  | "storyboard"
  | "narration"
  | "visuals"
  | "alignment"
  | "render";

/** The one next action a blocked or incomplete output offers. */
export type StudioNextActionKind =
  | "set-up-ai"
  | "recheck"
  | "confirm"
  | "resume"
  | "revise"
  | "change-style"
  | "clarify"
  | "approve-example"
  | "save"
  | "approve"
  | "download";

export interface StudioNextAction {
  kind: StudioNextActionKind;
  /** Accessible button text for the single offered action. */
  label: string;
}

/** Why a run or an output is not ready; secrets and URLs never appear here. */
export type StudioBlockerCode =
  | "setup-required"
  | "worker-offline"
  | "media"
  | "rights"
  | "evidence"
  | "clarification";

export interface StudioBlocker {
  code: StudioBlockerCode;
  message: string;
  nextAction: StudioNextAction;
}

/** A category of text disclosed before consent; secrets never leave the API. */
export type StudioOutgoingInput =
  | "topic"
  | "source-excerpts"
  | "preferences"
  | "intermediate-text"
  /** A few words the creator may type to name the example they want. */
  | "example-wish"
  /** A sentence the creator may type to say what the main answer should be. */
  | "answer-wish"
  /** The brand's voice, readers, examples and what to avoid. */
  | "brand-profile"
  | "change-instructions";

/**
 * What one confirmation authorizes at the one server-configured Nax-AI pair.
 * The disclosure names the destination, outgoing text, budget and change scope.
 */
export interface StudioDisclosure {
  /** Where disclosed text goes; null until an operator configures a pair. */
  destination: AiPair | null;
  /** Every category of text that leaves the API, including intermediate text. */
  inputs: StudioOutgoingInput[];
  /** Maximum completions one consent purchases, including retries. */
  completions: 8;
  /** Maximum characters accepted from one response before schema validation. */
  responseChars: 16000;
  /** A change may only rerun the outputs it names and their dependents. */
  changeScope: "named-outputs";
}

/** The fixed consent, evidence and artifact limits a preparation states. */
export interface StudioLimits {
  /** Ten minutes a preparation token stays valid. */
  previewSeconds: 600;
  /** One hour before consent stops authorizing new dispatches. */
  consentSeconds: 3600;
  /** At most eight ranked excerpts are included. */
  excerptCount: 8;
  /** At most 2000 UTF-8 characters per included excerpt. */
  excerptChars: 2000;
  /** At most eight completions per consent, including retries. */
  completions: 8;
  /** At most 16000 response characters before schema validation. */
  responseChars: 16000;
  /** At most 4000 code points in a serialized storyboard. */
  boardCodePoints: 4000;
}

/** One UTF-8 excerpt of untrusted source text a candidate may cite. */
export interface StudioExcerpt {
  /** Catalog entry or topic evidence id the excerpt came from. */
  id: string;
  title: string;
  /** Citation text displayed beside any assertion the excerpt supports. */
  citation: string;
  /** At most 2000 characters of source text; never dereferenced as a URL. */
  text: string;
}

/** One numbered prompt template shown before the creator consents. */
export interface StudioPrompt {
  /** One-based position in the numbered template list. */
  number: number;
  stage: StudioStageKey;
  template: string;
}

/** Local preferences echoed into consent; credentials are never preferences. */
export interface StudioPreferences {
  /** Default local voice for first Video preparation. */
  voice: NarrationVoice;
  /** Percent of preset tempo, 75-125. Omitted at 100. */
  speed?: number;
  /** Saved default style for a video topic. */
  style?: Style;
}

/** A validated change target; free text can never name anything else. */
export type StudioChangeTarget =
  | "brief"
  | "post"
  | "short"
  | "storyboard"
  | "narration"
  | "visuals"
  | "cover";

/** Plain-language change instructions constrained to validated targets. */
export interface StudioChange {
  text: string;
  targets: StudioChangeTarget[];
}

/** One output a previewed change would invalidate, and why. */
export interface StudioAffectedOutput {
  output: StudioOutput;
  stages: StudioStageKey[];
  reason: string;
}

/** The validated change scope shown before consenting to a revision. */
export interface StudioChangePreview {
  change: StudioChange;
  affected: StudioAffectedOutput[];
}

/** A read-only preparation with its expiring ten-minute consent token. */
export interface StudioPrepare {
  /** Opaque token bound to every displayed input; never a credential. */
  token: string;
  /** ISO-8601 instant the token expires, ten minutes after preparation. */
  expiresAt: string;
  topic: TopicInput;
  /** Selected provider and model, or null until a pair is configured. */
  provider: AiPair | null;
  /** Numbered prompt templates shown before consenting. */
  prompts: StudioPrompt[];
  /** Ranked source excerpts limited to 2000 characters each. */
  excerpts: StudioExcerpt[];
  /**
   * Excerpt ids that are topic claims, frozen at preparation. Writing binds a
   * citation to a claim only for these ids; catalog excerpts stay unlinked.
   */
  claimExcerptIds: string[];
  preferences: StudioPreferences;
  /** The brand as it was when prepared. The run keeps this copy. */
  brand?: BrandProfile;
  /** Examples the creator turned down in the topic's last run. They are sent, so the new run leaves them out too. */
  turnedDown?: string[];
  blockers: StudioBlocker[];
  limits: StudioLimits;
  disclosure: StudioDisclosure;
  /** Present only when previewing a change to an active run. */
  change: StudioChangePreview | null;
}

/**
 * The explicit confirmation that starts one run. Consent is the literal true
 * and is bound to every displayed input and output head; it is never inferred.
 */
export interface StudioStart {
  /** UUID identifying the submission even after response loss. */
  requestId: string;
  /** The expiring token the preparation returned. */
  token: string;
  consent: true;
}

/** The public status of a guided run; it is never inferred from a click. */
export type StudioRunStatus =
  | "queued"
  | "running"
  | "blocked"
  | "stopped"
  | "failed"
  | "review"
  | "approved";

/** The stage lifecycle states reported to the creator. */
export type StudioStageState =
  | "pending"
  | "running"
  | "done"
  | "skipped"
  | "blocked"
  | "failed";

interface StudioStageBase {
  stage: StudioStageKey;
  /** Human-readable stage label the live region announces. */
  label: string;
  /** Completed units within this stage. */
  completed: number;
  /** Total units the stage needs. */
  total: number;
}

/** One stage's progress; a blocked or failed stage always states why. */
export type StudioStage =
  | (StudioStageBase & { state: "pending" | "running" | "done" | "skipped"; reason?: never })
  | (StudioStageBase & { state: "blocked" | "failed"; reason: string });

/** Consent budget usage so far. */
export interface StudioUsage {
  /** Completions dispatched under the current consent, including retries. */
  completions: number;
  /** Completions still available before renewed consent is needed. */
  remaining: number;
}

/** The latest worker heartbeat and whether the worker is still online. */
export interface StudioWorkerStatus {
  /** Last heartbeat instant, null before any worker reported. */
  lastHeartbeatAt: string | null;
  /** False once 45 seconds pass without a heartbeat. */
  online: boolean;
}

/** The allowlisted private files a studio run can stream. */
export type StudioFileName =
  | "post.txt"
  | "short.txt"
  | "video.mp4"
  | "captions.vtt"
  | "captions.srt"
  | "cover.png"
  | "README.txt";

export type StudioFileMime =
  | "text/plain"
  | "video/mp4"
  | "text/vtt"
  | "application/x-subrip"
  | "image/png";

/** One allowlisted private file link; bytes are served with no-store. */
export interface StudioFileLink {
  name: StudioFileName;
  /** Same-origin route that streams the private bytes. */
  href: string;
  mime: StudioFileMime;
  bytes: number;
}

/** Why an output or package is not currently eligible to download. */
export type StudioEligibilityBlocker = CutBlocker | "approval" | "changes-requested";

export interface StudioEligibleOutput {
  eligible: boolean;
  blockedBy: StudioEligibilityBlocker | null;
}

/** Current eligibility for each output and for the combined ZIP. */
export interface StudioEligibility {
  post: StudioEligibleOutput;
  video: StudioEligibleOutput;
  both: StudioEligibleOutput;
}

/** One resolved claim-to-quote reference grounding candidate assertions. */
export interface StudioCitation {
  /** Citation id grounded blocks reference. */
  id: string;
  /** Excerpt id the quote was verified against. */
  excerptId: string;
  /** Topic claim this grounds, null when the excerpt maps to no claim. */
  claimId: string | null;
  title: string;
  citation: string;
  /** Exact quote verified to occur in the excerpt. */
  quote: string;
}

/** At least one citation id; empty references never ground a factual block. */
export type StudioCitationRefs = [string, ...string[]];

/** One piece of candidate copy; a factual block must cite at least one source. */
export type StudioBlock =
  | { kind: "factual"; text: string; citations: StudioCitationRefs }
  | { kind: "plain"; text: string; citations?: never };

/** The draft brief: audience, question, answer, example and evidence. */
export interface StudioBrief {
  audience: string;
  question: string;
  answer: string;
  example: string;
  /** The thing the example is about, in a few words, such as "a PDF". */
  subject?: string;
  /** The shared situation of a comparison; every later stage must reuse it exactly. */
  comparedOn?: string;
  evidence: StudioBlock[];
}

/** The fixed layouts the local worker can draw for one scene. */
export type StudioSceneLayout = "card" | "grid" | "steps" | "inside" | "ask" | "ask-photo" | "versus";

/** One original scene drawing: a fixed layout filled with short words. */
export interface StudioSceneGraphic {
  layout: StudioSceneLayout;
  title: string;
  /** May be empty. */
  subtitle: string;
  items: { name: string; text: string }[];
  /** Number of the emphasized item, counted from 1, or null. */
  highlight: number | null;
}

interface StudioCandidateBase {
  id: string;
  runId: string;
  /** Candidate version inside the run; a candidate is never rewritten in place. */
  version: number;
  /** Digest of the immutable inputs this candidate was produced from. */
  inputDigest: string;
  /** Step keys whose outputs this candidate depends on. */
  dependencies: string[];
  /** Resolved claim-to-quote references cited by grounded blocks. */
  citations: StudioCitation[];
}

/**
 * One private candidate outside official history, per output. Typed citation
 * references travel with the copy they ground, so the review shows the exact
 * evidence behind every spoken scene and every short-copy assertion.
 *
 * `shape` versions that representation: a shape 1 candidate was written before
 * per-block and per-scene references were recorded, so its assertions stay
 * unmapped instead of borrowing evidence they never recorded.
 */
export type StudioCandidate =
  | (StudioCandidateBase & { shape: 2; output: "Brief"; brief: StudioBrief })
  | (StudioCandidateBase & { shape: 1; output: "Post"; blocks: StudioBlock[]; short: string })
  | (StudioCandidateBase & { shape: 2; output: "Post"; blocks: StudioBlock[]; short: string; shortBlocks: StudioBlock[] })
  | (StudioCandidateBase & { shape: 1; output: "Video"; storyboard: PreviewBoard; short: string })
  | (StudioCandidateBase & {
      shape: 2;
      output: "Video";
      storyboard: PreviewBoard;
      short: string;
      shortBlocks: StudioBlock[];
      /**
       * Completion whose citations `shortBlocks` reference. Both mode copies
       * the Post short copy unchanged, so those references are Post-local and
       * never Video-local ids that could name unrelated evidence.
       */
      shortCitationOwner: "Post" | "Video";
      /** Citation ids grounding each of the five spoken scenes, in order. */
      sceneCitations: StudioCitationRefs[];
      /**
       * Drawing for each spoken scene, in order; null draws a plain title card.
       * Absent on candidates written before scenes had drawings.
       */
      sceneGraphics?: (StudioSceneGraphic | null)[];
    });

/** The latest candidate per output; null before that output has one. */
export interface StudioCandidates {
  brief: StudioCandidate | null;
  post: StudioCandidate | null;
  video: StudioCandidate | null;
}

/** The drafted example waiting for the creator, before any copy or media is made from it. */
export interface StudioExampleCheck {
  /** Brief candidate this decision is about. */
  candidateId: string;
  text: string;
  /** The main answer everything after this has to give. */
  answer?: string;
  /** What the creator asked the answer to say, to compare with it. */
  wantedAnswer?: string | null;
  /** Mistakes the creator asked to fix. */
  corrections?: string[];
  /** The example the creator asked for by name, to compare with this one. */
  wanted?: string | null;
  /** What the example is about; turning it down keeps this out. Null on briefs that never named it. */
  subject: string | null;
  /** The situation every compared item is judged on; null when nothing is compared. */
  comparedOn: string | null;
  /** The exact quotes the example cites. */
  sources: { title: string; citation: string; quote: string }[];
  /** Words in the example that no selected source contains: a hint, not a verdict. */
  unfamiliar: string[];
}

/** A spelling hint for the finished copy; it never says whether something is true. */
export interface StudioWordCheck {
  /** Words one letter away from a source word. */
  typos: { word: string; meant: string }[];
  /** Other words that no source the AI read contains. */
  unfamiliar: string[];
  /** Words the run's brand avoids that the copy uses. Absent without a brand. */
  avoided?: string[];
  /** Stretches of the post that a later paragraph says again almost word for word. */
  repeats?: string[];
  /** The answer the creator accepted, to hold the finished copy against. */
  answer?: string;
  /** Sentences with words such as "never" or "most" that none of their quotes supports. Absent without any. */
  wider?: string[];
  /** The approved example that the draft does not tell. Absent when it does. */
  untold?: string;
  /** Stretches taken over from a source word for word. Absent without any. */
  copied?: string[];
  /** Set when many sentences of the post are longer than the brand's examples lead to expect. */
  long?: { count: number; of: number; limit: number };
}

/** Everything the creator observes about one private run. */
export interface RunView {
  topicId: string;
  runId: string;
  /** Run version every action must name as its expectedVersion. */
  version: number;
  format: Format;
  status: StudioRunStatus;
  stages: StudioStage[];
  nextAction: StudioNextAction | null;
  /** Why the run is not ready; null for a healthy run. */
  reason: string | null;
  usage: StudioUsage;
  candidates: StudioCandidates;
  citations: StudioCitation[];
  files: StudioFileLink[];
  /** Set when Veyra started the run by itself. */
  automatic?: { confirmedAt: string };
  /** Set only while the run waits for the creator to accept its example. */
  example?: StudioExampleCheck | null;
  /** Set once a post or a script exists. */
  words?: StudioWordCheck | null;
  /** Zero-based scenes that show approved footage, so they have no drawing. */
  footage?: number[];
  /** Exact completed render to attach on save; absent/null before rendering. */
  renderJobId?: string | null;
  eligibility: StudioEligibility;
  worker: StudioWorkerStatus | null;
}

interface StudioActionBase {
  /** UUID identifying the submission across response loss and retries. */
  requestId: string;
  /** Run version the creator decided against. */
  expectedVersion: number;
}

/** Stop the active run; already saved work remains. */
export interface StudioStopAction extends StudioActionBase {
  kind: "stop";
}

/** Resume a stopped run; a fresh token is required after expiry or input change. */
export interface StudioResumeAction extends StudioActionBase {
  kind: "resume";
  token?: string;
}

/** Ask for a scoped change under freshly prepared consent. */
export interface StudioReviseAction extends StudioActionBase {
  kind: "revise";
  /** Fresh preparation token bound to this change and its targets. */
  token: string;
  change: StudioChange;
}

interface StudioExampleDecision extends StudioActionBase {
  kind: "example";
  /** Brief candidate the creator read. */
  candidateId: string;
}

/** Accept the drafted example, or ask the AI once more: for a different one, or for the one the creator names. */
export type StudioExampleAction =
  | (StudioExampleDecision & { decision: "use" | "another"; wish?: never; answer?: never; fix?: never })
  | (StudioExampleDecision & { decision: "wish"; /** At most 80 characters, on one line. */ wish: string; answer?: never; fix?: never })
  | (StudioExampleDecision & { decision: "answer"; wish?: never;
      /** What the answer should say, at most 200 characters on one line. The example stays. */
      answer?: string;
      /** A mistake to fix, under the same limits. It is followed but never mentioned. At least one of the two is present. */
      fix?: string });

/** Every word one scene drawing shows. Its layout, item count and emphasis stay as they are. */
export type StudioDrawingWords = Pick<StudioSceneGraphic, "title" | "subtitle" | "items">;

interface StudioEditBase extends StudioActionBase {
  kind: "edit";
  /** The Post version (paragraph) or Video version (scene, drawing) the creator read. */
  candidateId: string;
  /** Zero-based position. */
  index: number;
}
/**
 * Replaces the words of one post paragraph, one spoken scene or one scene
 * drawing with the creator's own, once everything is written. Nothing is sent to
 * the AI. The short copy is the five spoken lines, so it follows a corrected
 * scene, whose take, timing and render are redone. A corrected drawing redoes
 * only itself and the render.
 */
export type StudioEditAction =
  | (StudioEditBase & { part: "paragraph" | "scene"; words?: never;
      /** The whole new text: a paragraph of at most 4,000 characters, which may keep its line breaks, or a scene of at most 2,000 on one line. */
      text: string })
  | (StudioEditBase & { part: "drawing"; words: StudioDrawingWords; text?: never });

/** One output chosen for save against its current saved head. */
export interface StudioSaveOutput {
  output: "Post" | "Video";
  /** Candidate version the creator reviewed and chose. */
  candidateVersion: number;
  /** Saved head the new draft follows; null before the first draft. */
  expectedHeadId: string | null;
}

/** One quote as the creator saw it, named exactly in the confirmation. */
export interface StudioQuoteRef {
  /** The topic claim that covers it, null while the topic has none. */
  claimId: string | null;
  citation: string;
  quote: string;
}

/** One thing the current drafts rest on, against the topic's evidence as it is now. */
export interface StudioQuote extends StudioQuoteRef {
  title: string;
  /** The drafts that cite it. Every draft also rests on the Brief. */
  usedBy: StudioOutput[];
  /** Long quotes do not fit a claim and cannot be recorded. */
  state: "new" | "open" | "verified" | "disputed" | "long";
  /** Recording it adds its source to the topic. */
  newSource: boolean;
  /** The current brief already holds the claim that covers it. */
  inBrief: boolean;
}

/** What a creator checks before a run's drafts are saved. */
export interface StudioEvidence {
  topicId: string;
  runId: string;
  version: number;
  quotes: StudioQuote[];
  /** The drafted main answer. A newly confirmed brief takes it as its direction. */
  direction: string;
  /** Why no draft of this run can be saved, whatever is checked. */
  blocked: "topic" | "saved" | "stopped" | "writing" | null;
}

/** Save reviewed drafts. Only quotes the creator checked become verified claims. */
export interface StudioSaveAction extends StudioActionBase {
  kind: "save";
  /** The quotes checked at their source. Never inferred. */
  quotes: StudioQuoteRef[];
  outputs: StudioSaveOutput[];
  /** Reviewed render preview attached to its exact Video revision, if any. */
  jobId: string | null;
}

/** Approve a saved Post draft head. */
export interface StudioApprovePostAction extends StudioActionBase {
  kind: "approve";
  selection: "Post";
  postRevisionId: string;
  videoRevisionId?: never;
  jobId?: never;
}

/** Approve a saved Video script and, independently, its ready cut when named. */
export interface StudioApproveVideoAction extends StudioActionBase {
  kind: "approve";
  selection: "Video";
  postRevisionId?: never;
  videoRevisionId: string;
  /** Ready render job whose cut is approved; null approves the script only. */
  jobId: string | null;
}

/** Approve both saved output heads and the ready job in one explicit action. */
export interface StudioApproveBothAction extends StudioActionBase {
  kind: "approve";
  selection: "Both";
  postRevisionId: string;
  videoRevisionId: string;
  jobId: string | null;
}

/** Independent explicit approval naming precise saved heads per selection. */
export type StudioApproveAction =
  | StudioApprovePostAction
  | StudioApproveVideoAction
  | StudioApproveBothAction;

/** Every studio action: stop, resume, revise, decide the example, save or approve. */
export type StudioAction =
  | StudioStopAction
  | StudioResumeAction
  | StudioReviseAction
  | StudioExampleAction
  | StudioEditAction
  | StudioSaveAction
  | StudioApproveAction;

/** The worker steps a claimed studio job can ask for. */
export type StudioJobStep = "narration" | "visuals" | "alignment" | "render";

/** Local readiness a supervised worker advertises on every heartbeat. */
export interface StudioWorkerCapabilities {
  /** Present only when a local voice model is ready. */
  voice?: true;
  /** Present only when the offline aligner is ready. */
  aligner?: true;
  /** Present only when local Pillow graphics are ready. */
  graphics?: true;
  /** Present only when FFmpeg and ffprobe are ready. */
  ffmpeg?: true;
}

/** The version 1 heartbeat advertising currently available capabilities. */
export interface StudioWorkerHeartbeat {
  version: 1;
  workerId: string;
  capabilities: StudioWorkerCapabilities;
}

/** One frozen input a claimed job returns as canonical base64. */
export interface StudioJobInput {
  source: "media" | "take" | "clip";
  id: string;
  mime: PreviewInputMime | "video/mp4";
  /** Decoded byte length, under the existing per-asset limits. */
  bytes: number;
  /** Canonical base64 bytes under the same per-asset limits. */
  base64: string;
}

/** One explicit pronunciation alias applied before alignment. */
export interface StudioPronunciationAlias {
  /** Display word kept in the caption. */
  word: string;
  /** Spoken form matched in the decoded audio. */
  say: string;
}

/** Work for one narration take. */
export interface StudioNarrationPayload {
  line: string;
  voice: NarrationVoice;
  /** Percent of preset tempo, 75-125. Omitted at 100. */
  speed?: number;
  seed: number;
}

/** Approved matching material; rights are rechecked before promotion and export. */
export interface StudioVisualAsset {
  /** Matching input id in StudioJob.inputs. */
  inputId: string;
  mime: PreviewVisualMime;
  bytes: number;
  rights: string;
}

/** Work for one visual scene: approved material or an original illustration. */
export interface StudioVisualsPayload {
  style: Style;
  /** Frozen scene text and caption used to draw or label the visual. */
  scene: PreviewBoardScene;
  /** Approved matching material, or null to draw an original illustration. */
  asset: StudioVisualAsset | null;
  /** Short label drawn beside an original illustration. */
  label: string;
  /** Drawing for an original illustration; absent draws a plain title card. */
  graphic?: StudioSceneGraphic;
}

/** Work for one scene's word-level alignment. */
export interface StudioAlignmentPayload {
  line: string;
  /** Explicit pronunciation aliases; empty when none apply. */
  aliases: StudioPronunciationAlias[];
  /** At most twelve cues per scene; more speech must pause. */
  maxCues: 12;
  /** Cue boundaries rounded to 30 fps. */
  fps: 30;
}

/** One narration take descriptor supplied to a render. */
export interface StudioAudioDescriptor {
  /** Input id matching an entry in StudioJob.inputs. */
  inputId: string;
  beat: NarrationBeat;
  mime: "audio/flac";
  bytes: number;
}

/** Poster text drawn into the 1080 by 1920 PNG cover. */
export interface StudioCover {
  title: string;
  subtitle: string;
  style: Style;
}

/** Work for one whole-video render; audio names five ordered takes. */
export interface StudioRenderPayload {
  board: PreviewBoard;
  /** Five ordered narration takes, Hook through Takeaway. */
  audio: PreviewSlots<StudioAudioDescriptor>;
  /** Five ordered visual input ids compatible with the board style. */
  visuals: PreviewVisualIds;
  cover: StudioCover;
}

interface StudioJobBase {
  version: 1;
  jobId: string;
  leaseId: string;
  /** Digest pinning the frozen inputs through rendering and promotion. */
  inputDigest: string;
  /** Frozen base64 inputs returned on claim; empty on renew. */
  inputs: StudioJobInput[];
}

/** The version 1 claimed job: one typed payload per worker step. */
export type StudioJob =
  | (StudioJobBase & { step: "narration"; scene: NarrationBeat; payload: StudioNarrationPayload })
  | (StudioJobBase & { step: "visuals"; scene: NarrationBeat; payload: StudioVisualsPayload })
  | (StudioJobBase & { step: "alignment"; scene: NarrationBeat; payload: StudioAlignmentPayload })
  | (StudioJobBase & { step: "render"; scene: null; payload: StudioRenderPayload });

/** Lease identity echoed on renewal and finish. */
export interface StudioJobLease {
  version: 1;
  jobId: string;
  leaseId: string;
  step: StudioJobStep;
  inputDigest: string;
}

/** Renew one leased job; heartbeats every ten seconds hold a 45-second lease. */
export type StudioJobRenew = StudioJobLease;

/** One aligned scene cue in scene-local seconds. */
export interface StudioCue {
  start: number;
  end: number;
  text: string;
}

export interface StudioNarrationResult {
  /** Canonical base64 FLAC audio for the scene line. */
  audio: string;
}

export interface StudioVisualsResult {
  /** Canonical base64 MP4 clip for the scene. */
  clip: string;
}

export interface StudioAlignmentResult {
  cues: StudioCue[];
  /** Whole seconds the scene extends to cover decoded speech. */
  seconds: number;
}

export interface StudioRenderResult {
  /** Canonical base64 MP4. */
  mp4: string;
  /** Canonical base64 WebVTT. */
  vtt: string;
  /** Canonical base64 SRT. */
  srt: string;
  /** Canonical base64 1080 by 1920 PNG cover. */
  cover: string;
}

/** Sanitized failure a worker may report instead of a result. */
export type StudioJobFailure =
  | "media"
  | "needs-media"
  | "rights"
  | "duration"
  | "limit"
  | "tooling"
  | "worker"
  | "alignment"
  | "speech";

/** One result per job: video and VTT together, clips separately, or a failure. */
export type StudioJobFinish =
  | (StudioJobLease & { step: "render"; result: StudioRenderResult; error?: never })
  | (StudioJobLease & { step: "narration"; result: StudioNarrationResult; error?: never })
  | (StudioJobLease & { step: "visuals"; result: StudioVisualsResult; error?: never })
  | (StudioJobLease & { step: "alignment"; result: StudioAlignmentResult; error?: never })
  /** `misheard` is the zero-based position, among the line's space-separated words, of the first word not heard as written. */
  | (StudioJobLease & { step: "alignment"; result?: never; error: "speech"; misheard?: number })
  | (StudioJobLease & { result?: never; error: StudioJobFailure; misheard?: never });

/** What one private package download includes. */
export type StudioPackageSelection = "Post" | "Video" | "Both";

/**
 * One package request naming the exact approved heads it includes. Extra or
 * stale ids are declined rather than inferred from the current selection.
 */
export type StudioPackage =
  | {
      selection: "Post";
      expectedVersion: number;
      postRevisionId: string;
      videoRevisionId?: never;
      jobId?: never;
    }
  | {
      selection: "Video";
      expectedVersion: number;
      postRevisionId?: never;
      videoRevisionId: string;
      jobId: string;
    }
  | {
      selection: "Both";
      expectedVersion: number;
      postRevisionId: string;
      videoRevisionId: string;
      jobId: string;
    };
export type * from "./social";

/** Only the selected saved scene text is sent for planning. */
export interface MotionPlanRequest extends AiPair {
  confirmed: true;
  beat: MotionBeat;
  scene: PreviewBoardScene;
}
export interface MotionPlan {
  treatment: "motion" | "still" | "graphic" | "evidence";
  reason: string;
  direction: string;
}
