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
