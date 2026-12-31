import type { BrandGuide } from "@veyra/contracts";
import { BRAND_LIMITS, brandInput, brandNameKey, guideOf } from "../brands/brand-profile";
import { isNarrationSpeed } from "../topics/narration-view";
import {
  BACKUP_RECORD_TYPES,
  BackupInvalidError,
  isBackupRecordType,
  type BackupRecord,
} from "./backup-records";

/**
 * Checks one parsed record line in stream order and returns it as a record.
 * The function keeps the identities and references it has already seen, so an
 * archive gets one validator for all of its record lines.
 */
export type BackupRecordValidator = (line: unknown) => BackupRecord;

type JsonObject = Record<string, unknown>;

/** Identifiers are UUID strings, compared as PostgreSQL compares them. */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A real calendar date and time ending in the UTC designator. */
const UTC_TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/;

const RECORD_KEYS = ["type", "row"] as const;

const BRAND_KEYS = ["id", "name", "revision", "voice", "readers", "examples", "avoidWords", "avoidTopics"] as const;
const TOPIC_KEYS = ["id", "title", "format", "style", "archived"] as const;
const SOURCE_KEYS = ["id", "topicId", "kind", "value"] as const;
const CLAIM_KEYS = [
  "id",
  "topicId",
  "sourceId",
  "text",
  "status",
  "verificationLosses",
] as const;
const BRIEF_KEYS = ["id", "topicId", "version", "direction", "evidence"] as const;
const EVIDENCE_KEYS = [
  "claimId",
  "text",
  "sourceId",
  "kind",
  "value",
  "verificationLosses",
] as const;
const REVISION_KEYS = [
  "id",
  "topicId",
  "snapshotId",
  "kind",
  "version",
  "text",
] as const;
const DECISION_KEYS = ["revisionId", "status", "note"] as const;
const MEDIA_KEYS = [
  "id",
  "topicId",
  "name",
  "mime",
  "size",
  "rights",
  "bytesBase64",
] as const;
const SLOT_KEYS = ["topicId", "revisionId", "slot", "assetId"] as const;
const RENDER_JOB_KEYS = [
  "id",
  "topicId",
  "revisionId",
  "slots",
  "state",
  "progress",
  "receipt",
  "dedupeKey",
  "createdAt",
] as const;
const RENDER_SLOT_KEYS = ["Hook", "Setup", "Change", "Result", "Takeaway", "Audio"] as const;
const RECEIPT_KEYS = ["version", "jobId"] as const;
const NARRATION_TAKE_KEYS = [
  "id",
  "topicId",
  "revisionId",
  "beat",
  "line",
  "voice",
  "seed",
  "state",
  "queuedAt",
  "audioBase64",
] as const;
const NARRATION_SELECTION_KEYS = ["topicId", "revisionId", "beat", "takeId"] as const;
const PREVIEW_JOB_KEYS = [
  "id",
  "topicId",
  "revisionId",
  "rendererVersion",
  "board",
  "visuals",
  "soundtrack",
  "state",
  "error",
  "dedupeKey",
] as const;
const BOARD_KEYS = ["style", "scenes"] as const;
const SCENE_KEYS = ["seconds", "line", "caption", "note"] as const;
const PREVIEW_REQUEST_KEYS = [
  "topicId",
  "revisionId",
  "requestId",
  "payloadKey",
  "jobId",
] as const;
const PREVIEW_ARTIFACT_KEYS = ["topicId", "jobId", "kind", "bytesBase64"] as const;
const PREVIEW_DECISION_KEYS = ["jobId", "status", "note", "positionMs"] as const;
const MOTION_JOB_KEYS = [
  "id",
  "topicId",
  "revisionId",
  "beat",
  "sourceAssetId",
  "direction",
  "seed",
  "workflow",
  "state",
  "assetId",
  "requestId",
  "requestKey",
] as const;
const MOTION_CANDIDATE_KEYS = ["topicId", "jobId", "bytesBase64"] as const;

const RENDER_JOB_STATES = ["queued", "interrupted", "prepared"] as const;
const NARRATION_TAKE_STATES = ["queued", "interrupted", "ready", "failed"] as const;
const PREVIEW_JOB_STATES = ["queued", "interrupted", "ready", "failed"] as const;
const MOTION_JOB_STATES = ["queued", "interrupted", "failed", "ready"] as const;

function recordFailure(): never {
  throw new BackupInvalidError("record");
}

function referenceFailure(): never {
  throw new BackupInvalidError("reference");
}

function expectObject(value: unknown, keys: readonly string[]): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    recordFailure();
  }
  const object = value as JsonObject;
  const own = Object.keys(object);
  if (
    own.length !== keys.length ||
    !keys.every((key) => Object.prototype.hasOwnProperty.call(object, key))
  ) {
    recordFailure();
  }
  return object;
}

function stringField(value: unknown): string {
  if (typeof value !== "string") recordFailure();
  return value;
}

function nullableString(value: unknown): string | null {
  if (value === null) return null;
  return stringField(value);
}

function booleanField(value: unknown): boolean {
  if (typeof value !== "boolean") recordFailure();
  return value;
}

function integerField(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) recordFailure();
  return value;
}

function checkLosses(value:unknown):void {
  const losses = integerField(value);
  if (losses < 0 || losses > 2147483647) recordFailure();
}

function nullableInteger(value: unknown): number | null {
  if (value === null) return null;
  return integerField(value);
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) recordFailure();
  return value.toLowerCase();
}

function nullableIdentifier(value: unknown): string | null {
  if (value === null) return null;
  return identifier(value);
}

function timestampField(value: unknown): string {
  if (typeof value !== "string" || !isUtcTimestamp(value)) recordFailure();
  return value;
}

function isUtcTimestamp(value: string): boolean {
  const match = UTC_TIMESTAMP.exec(value);
  if (match === null) return false;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return false;
  const date = new Date(time);
  return (
    date.getUTCFullYear() === Number(match[1]) &&
    date.getUTCMonth() + 1 === Number(match[2]) &&
    date.getUTCDate() === Number(match[3]) &&
    date.getUTCHours() === Number(match[4]) &&
    date.getUTCMinutes() === Number(match[5]) &&
    date.getUTCSeconds() === Number(match[6])
  );
}

function stateField(value: unknown, allowed: readonly string[]): string {
  if (typeof value !== "string" || !allowed.includes(value)) recordFailure();
  return value;
}

/**
 * Whether a code unit is one of the standard base64 alphabet characters. A
 * media value runs to millions of characters, so the alphabet is checked one
 * code unit at a time: a regular expression over a whole value of that size
 * runs the engine's own recursion out of stack.
 */
function isBase64Code(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0x30 && code <= 0x39) || // 0-9
    code === 0x2b || // +
    code === 0x2f // /
  );
}

/**
 * Whether a value is canonical padded base64: the standard alphabet, complete
 * four-character groups, padding only at the end and zero unused trailing
 * bits, so exactly one string encodes any byte sequence. The alphabet check is
 * one linear pass, so a value of many megabytes costs its length and no stack.
 */
function isCanonicalBase64(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length % 4 !== 0) return false;
  if (value.length === 0) return true;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  for (let index = 0; index < value.length - padding; index += 1) {
    if (!isBase64Code(value.charCodeAt(index))) return false;
  }
  // The last group's unused trailing bits must be zero, so the tail is the
  // exact encoding of what it decodes to.
  const tail = value.slice(-4);
  return Buffer.from(tail, "base64").toString("base64") === tail;
}

function base64Field(value: unknown): string {
  if (!isCanonicalBase64(value)) recordFailure();
  return value;
}

function nullableBase64(value: unknown): string | null {
  if (value === null) return null;
  return base64Field(value);
}

/** The decoded length of a canonical base64 string, without decoding it. */
function decodedBase64Length(value: string): number {
  if (value.length === 0) return 0;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

interface ParsedRenderSlots {
  Hook: string;
  Setup: string;
  Change: string;
  Result: string;
  Takeaway: string;
  Audio: string | null;
}

function readRenderSlots(value: unknown): ParsedRenderSlots {
  const slots = expectObject(value, RENDER_SLOT_KEYS);
  return {
    Hook: identifier(slots.Hook),
    Setup: identifier(slots.Setup),
    Change: identifier(slots.Change),
    Result: identifier(slots.Result),
    Takeaway: identifier(slots.Takeaway),
    Audio: nullableIdentifier(slots.Audio),
  };
}

function readReceipt(value: unknown): void {
  if (value === null) return;
  const receipt = expectObject(value, RECEIPT_KEYS);
  integerField(receipt.version);
  identifier(receipt.jobId);
}

function readEvidence(value: unknown): void {
  if (!Array.isArray(value)) recordFailure();
  for (const entry of value) {
    const evidence = expectObject(entry, EVIDENCE_KEYS);
    identifier(evidence.claimId);
    stringField(evidence.text);
    identifier(evidence.sourceId);
    stringField(evidence.kind);
    stringField(evidence.value);
    checkLosses(evidence.verificationLosses);
  }
}

function readBoard(value: unknown): void {
  const board = expectObject(value, BOARD_KEYS);
  stringField(board.style);
  const scenes = board.scenes;
  if (!Array.isArray(scenes) || scenes.length !== 5) recordFailure();
  for (const scene of scenes) {
    const fields = expectObject(scene, SCENE_KEYS);
    integerField(fields.seconds);
    stringField(fields.line);
    stringField(fields.caption);
    stringField(fields.note);
  }
}

function readVisuals(value: unknown): (string | null)[] {
  if (!Array.isArray(value) || value.length !== 5) recordFailure();
  return value.map((entry) => nullableIdentifier(entry));
}

type ParsedSoundtrack =
  | { kind: "silent" }
  | { kind: "wav"; assetId: string }
  | { kind: "narration"; takeIds: string[] };

function readSoundtrack(value: unknown): ParsedSoundtrack {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    recordFailure();
  }
  const object = value as JsonObject;
  if (object.kind === "silent") {
    expectObject(object, ["kind"]);
    return { kind: "silent" };
  }
  if (object.kind === "wav") {
    const soundtrack = expectObject(object, ["kind", "assetId"]);
    return { kind: "wav", assetId: identifier(soundtrack.assetId) };
  }
  if (object.kind === "narration") {
    const soundtrack = expectObject(object, ["kind", "takeIds"]);
    const takeIds = soundtrack.takeIds;
    if (!Array.isArray(takeIds) || takeIds.length !== 5) recordFailure();
    return { kind: "narration", takeIds: takeIds.map((id) => identifier(id)) };
  }
  return recordFailure();
}

/** One composite identity, serialized so no field can spill into another. */
function compositeKey(...parts: (string | number)[]): string {
  return JSON.stringify(parts);
}

/** The identities and references one archive has already accepted. */
interface SeenRecords {
  brands: Set<string>;
  brandNames: Set<string>;
  topics: Set<string>;
  sources: Map<string, string>;
  claims: Set<string>;
  briefs: Map<string, string>;
  briefVersions: Set<string>;
  revisions: Map<string, string>;
  revisionVersions: Set<string>;
  decisions: Set<string>;
  media: Map<string, string>;
  slots: Set<string>;
  renderJobs: Set<string>;
  narrationTakes: Map<string, string>;
  narrationSelections: Set<string>;
  previewJobs: Map<string, { topicId: string; revisionId: string }>;
  previewRequests: Set<string>;
  previewArtifacts: Set<string>;
  previewDecisions: Set<string>;
  motionJobs: Map<string, string>;
  motionCandidates: Set<string>;
}

function createSeenRecords(): SeenRecords {
  return {
    brands: new Set(),
    brandNames: new Set(),
    topics: new Set(),
    sources: new Map(),
    claims: new Set(),
    briefs: new Map(),
    briefVersions: new Set(),
    revisions: new Map(),
    revisionVersions: new Set(),
    decisions: new Set(),
    media: new Map(),
    slots: new Set(),
    renderJobs: new Set(),
    narrationTakes: new Map(),
    narrationSelections: new Set(),
    previewJobs: new Map(),
    previewRequests: new Set(),
    previewArtifacts: new Set(),
    previewDecisions: new Set(),
    motionJobs: new Map(),
    motionCandidates: new Set(),
  };
}

function uniqueValue<T>(seen: Set<T>, identity: T): void {
  if (seen.has(identity)) referenceFailure();
  seen.add(identity);
}

/**
 * Creates the validator for one archive: it accepts each parsed record line
 * in stream order, checks the line's shape and type order, then checks that
 * its identity is new and every reference names an earlier accepted record of
 * the required topic or revision.
 */
export function createBackupValidator(): BackupRecordValidator {
  const seen = createSeenRecords();
  let lastTypeOrder = -1;

  return (line: unknown): BackupRecord => {
    const record = expectObject(line, RECORD_KEYS);
    const type = record.type;
    if (!isBackupRecordType(type)) recordFailure();
    const order = BACKUP_RECORD_TYPES.indexOf(type);
    if (order < lastTypeOrder) recordFailure();
    const row = record.row;

    switch (type) {
      case "brand": {
        const { id: brandId, revision, ...input } = expectObject(row,
          row !== null && typeof row === "object" && Object.hasOwn(row, "hashtags") ? [...BRAND_KEYS, "hashtags"] : BRAND_KEYS);
        const id = identifier(brandId);
        const revised = integerField(revision);
        const brand = brandInput(input);
        // Only the form a save would have stored, so limits and unique names hold.
        if (brand === null || JSON.stringify(brand) !== JSON.stringify({ name: input.name, ...guideOf(input as unknown as BrandGuide) }) || revised < 1 || revised > 2147483647) recordFailure();
        uniqueValue(seen.brands, id);
        uniqueValue(seen.brandNames, brandNameKey(brand.name));
        if (seen.brands.size > BRAND_LIMITS.brands) recordFailure();
        break;
      }
      case "topic": {
        const linked = row !== null && typeof row === "object" && Object.hasOwn(row, "brandId");
        const fields = expectObject(row, linked ? [...TOPIC_KEYS, "brandId"] : TOPIC_KEYS);
        if (linked && !seen.brands.has(identifier(fields.brandId))) referenceFailure();
        const id = identifier(fields.id);
        stringField(fields.title);
        stringField(fields.format);
        nullableString(fields.style);
        booleanField(fields.archived);
        uniqueValue(seen.topics, id);
        break;
      }
      case "source": {
        const fields = expectObject(row, SOURCE_KEYS);
        const id = identifier(fields.id);
        const topicId = identifier(fields.topicId);
        stringField(fields.kind);
        stringField(fields.value);
        if (seen.sources.has(id)) referenceFailure();
        if (!seen.topics.has(topicId)) referenceFailure();
        seen.sources.set(id, topicId);
        break;
      }
      case "claim": {
        const fields = expectObject(row, CLAIM_KEYS);
        const id = identifier(fields.id);
        const topicId = identifier(fields.topicId);
        const sourceId = identifier(fields.sourceId);
        stringField(fields.text);
        stringField(fields.status);
        checkLosses(fields.verificationLosses);
        uniqueValue(seen.claims, id);
        if (seen.sources.get(sourceId) !== topicId) referenceFailure();
        break;
      }
      case "brief": {
        const fields = expectObject(row, BRIEF_KEYS);
        const id = identifier(fields.id);
        const topicId = identifier(fields.topicId);
        const version = integerField(fields.version);
        stringField(fields.direction);
        readEvidence(fields.evidence);
        const versionIdentity = compositeKey(topicId, version);
        if (seen.briefs.has(id) || seen.briefVersions.has(versionIdentity)) {
          referenceFailure();
        }
        if (!seen.topics.has(topicId)) referenceFailure();
        seen.briefs.set(id, topicId);
        seen.briefVersions.add(versionIdentity);
        break;
      }
      case "revision": {
        const fields = expectObject(row, REVISION_KEYS);
        const id = identifier(fields.id);
        const topicId = identifier(fields.topicId);
        const snapshotId = identifier(fields.snapshotId);
        const kind = stringField(fields.kind);
        const version = integerField(fields.version);
        stringField(fields.text);
        const versionIdentity = compositeKey(topicId, kind, version);
        if (seen.revisions.has(id) || seen.revisionVersions.has(versionIdentity)) {
          referenceFailure();
        }
        if (seen.briefs.get(snapshotId) !== topicId) referenceFailure();
        seen.revisions.set(id, topicId);
        seen.revisionVersions.add(versionIdentity);
        break;
      }
      case "decision": {
        const fields = expectObject(row, DECISION_KEYS);
        const revisionId = identifier(fields.revisionId);
        stateField(fields.status, ["In review", "Approved", "Changes requested"]);
        nullableString(fields.note);
        uniqueValue(seen.decisions, revisionId);
        if (!seen.revisions.has(revisionId)) referenceFailure();
        break;
      }
      case "media": {
        const fields = expectObject(row, MEDIA_KEYS);
        const id = identifier(fields.id);
        const topicId = identifier(fields.topicId);
        stringField(fields.name);
        stringField(fields.mime);
        const size = integerField(fields.size);
        stringField(fields.rights);
        const bytesBase64 = base64Field(fields.bytesBase64);
        if (size !== decodedBase64Length(bytesBase64)) recordFailure();
        if (seen.media.has(id)) referenceFailure();
        if (!seen.topics.has(topicId)) referenceFailure();
        seen.media.set(id, topicId);
        break;
      }
      case "slot": {
        const fields = expectObject(row, SLOT_KEYS);
        const topicId = identifier(fields.topicId);
        const revisionId = identifier(fields.revisionId);
        const slot = stringField(fields.slot);
        const assetId = identifier(fields.assetId);
        const identity = compositeKey(revisionId, slot);
        if (seen.slots.has(identity)) referenceFailure();
        if (seen.revisions.get(revisionId) !== topicId) referenceFailure();
        if (seen.media.get(assetId) !== topicId) referenceFailure();
        seen.slots.add(identity);
        break;
      }
      case "renderJob": {
        const fields = expectObject(row, RENDER_JOB_KEYS);
        const id = identifier(fields.id);
        const topicId = identifier(fields.topicId);
        const revisionId = identifier(fields.revisionId);
        const slots = readRenderSlots(fields.slots);
        stateField(fields.state, RENDER_JOB_STATES);
        integerField(fields.progress);
        readReceipt(fields.receipt);
        stringField(fields.dedupeKey);
        timestampField(fields.createdAt);
        if (seen.renderJobs.has(id)) referenceFailure();
        if (seen.revisions.get(revisionId) !== topicId) referenceFailure();
        for (const assetId of [
          slots.Hook,
          slots.Setup,
          slots.Change,
          slots.Result,
          slots.Takeaway,
          slots.Audio,
        ]) {
          if (assetId !== null && seen.media.get(assetId) !== topicId) {
            referenceFailure();
          }
        }
        seen.renderJobs.add(id);
        break;
      }
      case "narrationTake": {
        const withSpeed = row !== null && typeof row === "object" && Object.hasOwn(row, "speed");
        const fields = expectObject(row, withSpeed ? [...NARRATION_TAKE_KEYS, "speed"] : NARRATION_TAKE_KEYS);
        if (withSpeed && !isNarrationSpeed(fields.speed)) recordFailure();
        const id = identifier(fields.id);
        const topicId = identifier(fields.topicId);
        const revisionId = identifier(fields.revisionId);
        stringField(fields.beat);
        stringField(fields.line);
        stringField(fields.voice);
        integerField(fields.seed);
        stateField(fields.state, NARRATION_TAKE_STATES);
        timestampField(fields.queuedAt);
        nullableBase64(fields.audioBase64);
        if (seen.narrationTakes.has(id)) referenceFailure();
        if (seen.revisions.get(revisionId) !== topicId) referenceFailure();
        seen.narrationTakes.set(id, topicId);
        break;
      }
      case "narrationSelection": {
        const fields = expectObject(row, NARRATION_SELECTION_KEYS);
        const topicId = identifier(fields.topicId);
        const revisionId = identifier(fields.revisionId);
        const beat = stringField(fields.beat);
        const takeId = identifier(fields.takeId);
        const identity = compositeKey(revisionId, beat);
        if (seen.narrationSelections.has(identity)) referenceFailure();
        if (seen.revisions.get(revisionId) !== topicId) referenceFailure();
        if (seen.narrationTakes.get(takeId) !== topicId) referenceFailure();
        seen.narrationSelections.add(identity);
        break;
      }
      case "previewJob": {
        const fields = expectObject(row, PREVIEW_JOB_KEYS);
        const id = identifier(fields.id);
        const topicId = identifier(fields.topicId);
        const revisionId = identifier(fields.revisionId);
        integerField(fields.rendererVersion);
        readBoard(fields.board);
        const visuals = readVisuals(fields.visuals);
        const soundtrack = readSoundtrack(fields.soundtrack);
        stateField(fields.state, PREVIEW_JOB_STATES);
        nullableString(fields.error);
        stringField(fields.dedupeKey);
        if (seen.previewJobs.has(id)) referenceFailure();
        if (seen.revisions.get(revisionId) !== topicId) referenceFailure();
        for (const assetId of visuals) {
          if (assetId !== null && seen.media.get(assetId) !== topicId) {
            referenceFailure();
          }
        }
        if (soundtrack.kind === "wav" && seen.media.get(soundtrack.assetId) !== topicId) {
          referenceFailure();
        }
        if (soundtrack.kind === "narration") {
          for (const takeId of soundtrack.takeIds) {
            if (seen.narrationTakes.get(takeId) !== topicId) referenceFailure();
          }
        }
        seen.previewJobs.set(id, { topicId, revisionId });
        break;
      }
      case "previewRequest": {
        const fields = expectObject(row, PREVIEW_REQUEST_KEYS);
        const topicId = identifier(fields.topicId);
        const revisionId = identifier(fields.revisionId);
        const requestId = identifier(fields.requestId);
        stringField(fields.payloadKey);
        const jobId = identifier(fields.jobId);
        const identity = compositeKey(revisionId, requestId);
        if (seen.previewRequests.has(identity)) referenceFailure();
        const job = seen.previewJobs.get(jobId);
        if (
          job === undefined ||
          job.topicId !== topicId ||
          job.revisionId !== revisionId
        ) {
          referenceFailure();
        }
        seen.previewRequests.add(identity);
        break;
      }
      case "previewArtifact": {
        const fields = expectObject(row, PREVIEW_ARTIFACT_KEYS);
        const topicId = identifier(fields.topicId);
        const jobId = identifier(fields.jobId);
        const kind = stringField(fields.kind);
        base64Field(fields.bytesBase64);
        const identity = compositeKey(jobId, kind);
        if (seen.previewArtifacts.has(identity)) referenceFailure();
        const job = seen.previewJobs.get(jobId);
        if (job === undefined || job.topicId !== topicId) referenceFailure();
        seen.previewArtifacts.add(identity);
        break;
      }
      case "previewDecision": {
        const fields = expectObject(row, PREVIEW_DECISION_KEYS);
        const jobId = identifier(fields.jobId);
        stringField(fields.status);
        nullableString(fields.note);
        nullableInteger(fields.positionMs);
        uniqueValue(seen.previewDecisions, jobId);
        if (!seen.previewJobs.has(jobId)) referenceFailure();
        break;
      }
      case "motionJob": {
        const fields = expectObject(row, MOTION_JOB_KEYS);
        const id = identifier(fields.id);
        const topicId = identifier(fields.topicId);
        const revisionId = identifier(fields.revisionId);
        stringField(fields.beat);
        const sourceAssetId = identifier(fields.sourceAssetId);
        stringField(fields.direction);
        integerField(fields.seed);
        stringField(fields.workflow);
        stateField(fields.state, MOTION_JOB_STATES);
        const assetId = nullableIdentifier(fields.assetId);
        identifier(fields.requestId);
        stringField(fields.requestKey);
        if (seen.motionJobs.has(id)) referenceFailure();
        if (seen.revisions.get(revisionId) !== topicId) referenceFailure();
        if (seen.media.get(sourceAssetId) !== topicId) referenceFailure();
        if (assetId !== null && seen.media.get(assetId) !== topicId) referenceFailure();
        seen.motionJobs.set(id, topicId);
        break;
      }
      case "motionCandidate": {
        const fields = expectObject(row, MOTION_CANDIDATE_KEYS);
        const topicId = identifier(fields.topicId);
        const jobId = identifier(fields.jobId);
        base64Field(fields.bytesBase64);
        uniqueValue(seen.motionCandidates, jobId);
        if (seen.motionJobs.get(jobId) !== topicId) referenceFailure();
        break;
      }
      default:
        return recordFailure();
    }

    lastTypeOrder = order;
    return line as BackupRecord;
  };
}
