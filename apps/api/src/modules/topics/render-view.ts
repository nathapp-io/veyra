import type {
  EditorialState,
  MediaSelection,
  RenderJob,
  RenderReceipt,
  RenderSlots,
} from "@veyra/contracts";
import { MEDIA_SLOTS, type RenderConflict } from "./topic-store";

/** The persisted lifecycle states; `interrupted` is a read projection (US-003). */
export type StoredRenderState = "queued" | "running" | "prepared";

/** One stored render job row as both stores hold it; the lease stays private. */
export interface StoredRenderJob {
  id: string;
  topicId: string;
  revisionId: string;
  slots: RenderSlots;
  state: StoredRenderState;
  progress: 0 | 50 | 100;
  receipt: RenderReceipt | null;
}

/** The six saved slot values of one Video revision, null for unset slots. */
export type SavedSlots = Record<MediaSelection["slot"], string | null>;

/** The six slot values of one revision from its (slot, assetId) rows. */
export function savedSlotsFrom(chosen: ReadonlyMap<string, string>): SavedSlots {
  const slots = Object.fromEntries(
    MEDIA_SLOTS.map((slot) => [slot, chosen.get(slot) ?? null]),
  ) as SavedSlots;
  return slots;
}

/**
 * The canonical dedupe key of one input: the fixed ordered tuple of topic,
 * revision and all six slots, with an unset slot as an empty field. UUIDs
 * compare case-insensitively, as PostgreSQL does, and because the tuple order
 * is fixed the key order of a submitted slots object never changes the key.
 */
export function renderKey(topicId: string, revisionId: string, slots: SavedSlots): string {
  return [topicId, revisionId, ...MEDIA_SLOTS.map((slot) => slots[slot])]
    .map((value) => (value === null ? "" : value.toLowerCase()))
    .join(":");
}

/** Everything both stores read to answer one render admission. */
export interface RenderAdmission {
  /** The stored topic and owned Video revision ids, canonical as persisted. */
  topicId: string;
  revisionId: string;
  /** The topic's current Video head, or null when it has none. */
  headRevisionId: string | null;
  /** The revision's editorial status; null means Draft, with no decision. */
  status: EditorialState["status"] | null;
  /** Whether the evidence the revision's brief captured lost verification. */
  needsReview: boolean;
  /** The six saved slot values of the owned Video revision. */
  savedSlots: SavedSlots;
}

/**
 * The frozen slots one admission would persist, or the domain conflict that
 * stops it. Both stores run this same plan: the head and its approval first,
 * then the evidence flag, then every confirmed visual, then the exact saved
 * selection, Audio included. A submission that names a slot the revision does
 * not hold conflicts; a null Audio matches only an unassigned Audio.
 */
export function planRenderAdmission(
  admission: RenderAdmission,
  submitted: RenderSlots,
): RenderSlots | RenderConflict {
  if ((admission.headRevisionId?.toLowerCase() ?? null) !== admission.revisionId.toLowerCase()) {
    return { conflict: true };
  }
  if (admission.status !== "Approved") {
    return { conflict: true };
  }
  if (admission.needsReview) {
    return { conflict: true };
  }
  const { Hook, Setup, Change, Result, Takeaway, Audio } = admission.savedSlots;
  if (Hook === null || Setup === null || Change === null || Result === null || Takeaway === null) {
    return { conflict: true };
  }
  // The submitted selection must be the saved one slot for slot.
  const frozen: RenderSlots = { Hook, Setup, Change, Result, Takeaway, Audio };
  for (const slot of MEDIA_SLOTS) {
    if (canonicalSlot(submitted[slot]) !== canonicalSlot(frozen[slot])) {
      return { conflict: true };
    }
  }
  return frozen;
}

/** One submitted or stored slot value as it compares: lowercased, null if unset. */
function canonicalSlot(value: string | null | undefined): string | null {
  return typeof value === "string" ? value.toLowerCase() : null;
}

/**
 * Projects one stored row into the exact public job shape. Every call returns
 * a detached copy; the lease and its deadline never leave storage.
 */
export function projectRenderJob(job: StoredRenderJob): RenderJob {
  const base = {
    id: job.id,
    topicId: job.topicId,
    revisionId: job.revisionId,
    slots: { ...job.slots },
  };
  if (job.state === "queued") {
    return { ...base, state: "queued", progress: 0, receipt: null };
  }
  if (job.state === "running") {
    if (job.progress !== 0 && job.progress !== 50) {
      throw new TypeError(`Running render job ${job.id} has progress ${job.progress}`);
    }
    return { ...base, state: "running", progress: job.progress, receipt: null };
  }
  if (job.receipt === null) {
    throw new TypeError(`Prepared render job ${job.id} has no receipt`);
  }
  return { ...base, state: "prepared", progress: 100, receipt: { ...job.receipt } };
}
