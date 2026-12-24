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

export interface MediaAsset {
  id: string;
  name: string;
  mime: MediaImport["mime"];
  size: number;
  rights: string;
}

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

export type NarrationVoice = "River" | "Cedar";

export type NarrationState = "queued" | "running" | "interrupted" | "ready" | "failed";

export interface QueueTake {
  id: string;
  beat: NarrationBeat;
  line: string;
  voice: NarrationVoice;
  seed: number;
}

/** Public take lifecycle state; the worker lease is intentionally excluded. */
export interface NarrationTake {
  id: string;
  revisionId: string;
  beat: NarrationBeat;
  voice: NarrationVoice;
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
  seed: number;
}

export interface FinishTake {
  lease: string;
  audio: string | null;
}
