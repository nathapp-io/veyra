import type {
  BrandProfile,
  Claim,
  CutDecision,
  Format,
  MediaSelection,
  ResearchSource,
  Style,
} from "@veyra/contracts";
import type {
  StoredDecision,
  StoredRevision,
  StoredSnapshot,
} from "../topics/brief-view";
import type { StoredMotionJob } from "../topics/motion-view";
import type {
  StoredNarrationSelection,
  StoredNarrationTake,
} from "../topics/narration-view";
import type { StoredPreviewJob } from "../topics/preview-view";
import type { StoredRenderJob } from "../topics/render-view";
import type { PreviewArtifactKind } from "../topics/topic-store";

/** The one archive format this codec reads and writes. */
export type BackupFormat = "VeyraBackup/1";

/** The first line of every archive, describing the format and export time. */
export interface BackupHeader {
  format: BackupFormat;
  createdAt: string;
}

/** The header plus the totals `summarizeBackup` and a restore report. */
export interface BackupSummary extends BackupHeader {
  records: number;
  counts: BackupCounts;
}

/**
 * Why an archive was refused. The four fixed words keep the error message
 * free of record content and driver details.
 */
export type BackupReason = "format" | "record" | "reference" | "checksum";

/** One invalid archive, carrying only its fixed reason word. */
export class BackupInvalidError extends Error {
  constructor(readonly reason: BackupReason) {
    super(`Backup archive is invalid: ${reason}`);
    this.name = "BackupInvalidError";
  }
}

/**
 * Every record type in the order the archive groups them: each type appears
 * as one contiguous group in the order of this table.
 */
export const BACKUP_RECORD_TYPES = [
  "brand",
  "topic",
  "source",
  "claim",
  "brief",
  "revision",
  "decision",
  "media",
  "slot",
  "renderJob",
  "narrationTake",
  "narrationSelection",
  "previewJob",
  "previewRequest",
  "previewArtifact",
  "previewDecision",
  "motionJob",
  "motionCandidate",
] as const;

export type BackupRecordType = (typeof BACKUP_RECORD_TYPES)[number];

/** How many records of each type an archive holds. */
export type BackupCounts = Record<BackupRecordType, number>;

/** Whether a value names one record type of the table. */
export function isBackupRecordType(value: unknown): value is BackupRecordType {
  return (
    typeof value === "string" && (BACKUP_RECORD_TYPES as readonly string[]).includes(value)
  );
}

/** One topic row: the editable header fields as stored. */
export interface BackupTopicRow {
  id: string;
  title: string;
  format: Format;
  style: Style | null;
  archived: boolean;
  /** Present only for a topic with a brand, so other archives read as before. */
  brandId?: string;
}

/** One brand profile as stored. */
export type BackupBrandRow = BrandProfile;

/** One research source row. */
export interface BackupSourceRow {
  id: string;
  topicId: string;
  kind: ResearchSource["kind"];
  value: string;
}

/** One claim row beside its private verification counter. */
export interface BackupClaimRow {
  id: string;
  topicId: string;
  sourceId: string;
  text: string;
  status: Claim["status"];
  verificationLosses: number;
}

/** One frozen brief snapshot row, evidence counters included. */
export type BackupBriefRow = StoredSnapshot;

/** One saved output revision row. */
export type BackupRevisionRow = StoredRevision;

/** One stored editorial decision row. */
export type BackupDecisionRow = StoredDecision;

/** One imported or derived media asset row with its bytes as base64. */
export interface BackupMediaRow {
  id: string;
  topicId: string;
  name: string;
  mime: string;
  size: number;
  rights: string;
  bytesBase64: string;
}

/** One saved media slot assignment of a revision. */
export interface BackupSlotRow {
  topicId: string;
  revisionId: string;
  slot: MediaSelection["slot"];
  assetId: string;
}

/** The lifecycle states a render job carries in an archive. */
export type BackupRenderState = "queued" | "interrupted" | "prepared";

/** One render job row without its worker lease, plus its input key and time. */
export type BackupRenderJobRow = Omit<
  StoredRenderJob,
  "lease" | "leaseExpiresAt" | "state"
> & {
  state: BackupRenderState;
  dedupeKey: string;
  createdAt: string;
};

/** The lifecycle states a narration take carries in an archive. */
export type BackupNarrationState = "queued" | "interrupted" | "ready" | "failed";

/** One narration take row without its lease, with queuedAt and audio bytes. */
export type BackupNarrationTakeRow = Omit<
  StoredNarrationTake,
  "lease" | "leaseExpiresAt" | "state" | "queuedAt"
> & {
  state: BackupNarrationState;
  queuedAt: string;
  audioBase64: string | null;
};

/** One chosen narration take of a revision beat. */
export type BackupNarrationSelectionRow = StoredNarrationSelection;

/** The lifecycle states a preview job carries in an archive. */
export type BackupPreviewState = "queued" | "interrupted" | "ready" | "failed";

/** One preview job row without its lease or claim count, plus its input key. */
export type BackupPreviewJobRow = Omit<
  StoredPreviewJob,
  "lease" | "leaseExpiresAt" | "attempts" | "state"
> & {
  state: BackupPreviewState;
  dedupeKey: string;
};

/** One accepted preview request identity and the job it answered. */
export interface BackupPreviewRequestRow {
  topicId: string;
  revisionId: string;
  requestId: string;
  payloadKey: string;
  jobId: string;
}

/** One preview artifact row with its bytes as base64. */
export interface BackupPreviewArtifactRow {
  topicId: string;
  jobId: string;
  kind: PreviewArtifactKind;
  bytesBase64: string;
}

/** One recorded cut review decision. */
export interface BackupPreviewDecisionRow {
  jobId: string;
  status: CutDecision["status"];
  note: string | null;
  positionMs: number | null;
}

/** The lifecycle states a motion job carries in an archive. */
export type BackupMotionState = "queued" | "interrupted" | "failed" | "ready";

/**
 * One motion job row without its lease, deadline and insertion sequence. The
 * transfer consent is not carried: a restored job was admitted and always
 * stores the literal consent.
 */
export type BackupMotionJobRow = Omit<
  StoredMotionJob,
  "lease" | "leaseExpiresAt" | "seq" | "state"
> & {
  state: BackupMotionState;
};

/** One motion candidate row with its bytes as base64. */
export interface BackupMotionCandidateRow {
  topicId: string;
  jobId: string;
  bytesBase64: string;
}

/** One parsed record line: a type and the exact row of plain JSON values. */
export type BackupRecord =
  | { type: "brand"; row: BackupBrandRow }
  | { type: "topic"; row: BackupTopicRow }
  | { type: "source"; row: BackupSourceRow }
  | { type: "claim"; row: BackupClaimRow }
  | { type: "brief"; row: BackupBriefRow }
  | { type: "revision"; row: BackupRevisionRow }
  | { type: "decision"; row: BackupDecisionRow }
  | { type: "media"; row: BackupMediaRow }
  | { type: "slot"; row: BackupSlotRow }
  | { type: "renderJob"; row: BackupRenderJobRow }
  | { type: "narrationTake"; row: BackupNarrationTakeRow }
  | { type: "narrationSelection"; row: BackupNarrationSelectionRow }
  | { type: "previewJob"; row: BackupPreviewJobRow }
  | { type: "previewRequest"; row: BackupPreviewRequestRow }
  | { type: "previewArtifact"; row: BackupPreviewArtifactRow }
  | { type: "previewDecision"; row: BackupPreviewDecisionRow }
  | { type: "motionJob"; row: BackupMotionJobRow }
  | { type: "motionCandidate"; row: BackupMotionCandidateRow };
