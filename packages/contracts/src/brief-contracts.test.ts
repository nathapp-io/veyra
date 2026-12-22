import type {
  BriefEvidence,
  BriefHistoryEntry,
  BriefSnapshot,
  BriefView,
  Claim,
  FreezeBriefInput,
  Research,
  ResearchSource,
  Topic,
} from "./index";

const source: ResearchSource = { id: "source-id", kind: "citation", value: "Citation" };
const claim: Claim = { id: "claim-id", sourceId: source.id, text: "Claim text", status: "verified" };
const evidence: BriefEvidence = {
  claimId: claim.id,
  text: claim.text,
  sourceId: source.id,
  kind: source.kind,
  value: source.value,
};
const snapshot: BriefSnapshot = {
  id: "snapshot-id",
  topicId: "topic-id",
  version: 1,
  direction: "Write clearly",
  evidence: [evidence],
};
const historyEntry: BriefHistoryEntry = { snapshot, needsReview: false };
const view: BriefView = {
  previewToken: "opaque",
  verified: [evidence],
  openCount: 0,
  disputedCount: 0,
  history: [historyEntry],
};
const freezeInput: FreezeBriefInput = { direction: "Write clearly", previewToken: view.previewToken };
// @ts-expect-error FreezeBriefInput must not accept evidence supplied by a consumer.
const invalidFreezeInput: FreezeBriefInput = { direction: "Write clearly", previewToken: "opaque", evidence: [] };

const topic: Topic = { id: "topic-id", title: "Topic", format: "Post" };
const research: Research = { sources: [source], claims: [claim] };

void [freezeInput, invalidFreezeInput, topic, research];
