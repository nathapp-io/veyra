import type {
  MediaAsset,
  MediaView,
  MotionBeat,
  MotionProvenance,
  MotionWorkflow,
} from "@veyra/contracts";

/** The five visual beats a saved storyboard has, in scene order. */
export const VISUAL_BEATS: readonly MotionBeat[] = [
  "Hook",
  "Setup",
  "Change",
  "Result",
  "Takeaway",
];

/** The six slot names every saved media view carries. */
export const MEDIA_SLOTS = [...VISUAL_BEATS, "Audio"] as const;

export const profiles: Record<MotionWorkflow, string> = {
  "wan22-i2v-v1": "Wan 2.2 · 5B · Standard",
  "wan22-5b-shift5-v1": "Wan 2.2 · 5B · Shift 5 trial",
  "wan22-a14b-v1": "Wan 2.2 · A14B · Dual model trial",
};

export function isProfile(value: unknown): value is MotionWorkflow {
  return typeof value === "string" && Object.hasOwn(profiles, value);
}

const MIMES = ["image/png", "image/jpeg", "audio/wav", "video/mp4"] as const;
const ASSET_KEYS = ["id", "name", "mime", "size", "rights"];
const PROVENANCE_KEYS = ["jobId", "sourceAssetId", "revisionId", "beat", "workflow"];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The object's own keys are exactly `keys`, in any order. */
export function sameKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const actual = Object.keys(value).sort().join(",");
  return actual === [...keys].sort().join(",");
}

/** One stored id as the studio compares it: a canonical lowercase UUID. */
export function isCanonicalUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value,
    )
  );
}

export function isMotionBeat(value: unknown): value is MotionBeat {
  return (
    typeof value === "string" && (VISUAL_BEATS as readonly string[]).includes(value)
  );
}

function isMediaMime(value: unknown): value is MediaAsset["mime"] {
  return (
    typeof value === "string" && (MIMES as readonly string[]).includes(value)
  );
}

/**
 * Provenance a generated clip reports, and never a partial one: the job, the
 * still it animated, the one revision and beat that own it and the pinned
 * workflow. When the reader knows which revision it is looking at, a clip of
 * another revision is refused too.
 */
export function validProvenance(
  value: unknown,
  revisionId?: string,
): value is MotionProvenance {
  return (
    isRecord(value) &&
    sameKeys(value, PROVENANCE_KEYS) &&
    isCanonicalUuid(value.jobId) &&
    isCanonicalUuid(value.sourceAssetId) &&
    isCanonicalUuid(value.revisionId) &&
    isMotionBeat(value.beat) &&
    isProfile(value.workflow) &&
    (revisionId === undefined || value.revisionId === revisionId)
  );
}

/**
 * One stored asset as a metadata read reports it: an ordinary import, or a
 * derived MP4 that reports the motion job it came from. Provenance on a still,
 * a WAV or an ordinary import is refused.
 */
export function validAsset(value: unknown, revisionId?: string): value is MediaAsset {
  if (!isRecord(value)) return false;
  const derived = sameKeys(value, [...ASSET_KEYS, "generated"]);
  if (!derived && !sameKeys(value, ASSET_KEYS)) return false;
  if (typeof value.id !== "string" || value.id === "") return false;
  if (typeof value.name !== "string") return false;
  if (!isMediaMime(value.mime)) return false;
  if (
    typeof value.size !== "number" ||
    !Number.isInteger(value.size) ||
    value.size < 0
  ) {
    return false;
  }
  if (typeof value.rights !== "string") return false;
  if (!derived) return true;
  // Only a derived MP4 may carry provenance, and only a complete one.
  return value.mime === "video/mp4" && validProvenance(value.generated, revisionId);
}

/** The provenance of a generated clip, or null for an imported asset. */
export function generatedOf(asset: MediaAsset): MotionProvenance | null {
  return asset.mime === "video/mp4" && asset.generated !== undefined
    ? asset.generated
    : null;
}

/**
 * A complete MediaView for exactly the requested saved revision. The library
 * is topic-wide, so its assets carry their own complete provenance whatever
 * revision the panel displays: a generated clip of an earlier revision stays
 * valid library metadata. It binds to one revision and one beat only where a
 * slot actually displays it, so no slot may show another revision's clip,
 * another beat's clip or the soundtrack in its place.
 */
export function validMediaView(
  value: unknown,
  revisionId: string,
): value is MediaView {
  if (!isRecord(value) || !sameKeys(value, ["revisionId", "assets", "slots"])) {
    return false;
  }
  if (value.revisionId !== revisionId) return false;
  if (
    !Array.isArray(value.assets) ||
    !value.assets.every((asset) => validAsset(asset))
  ) {
    return false;
  }
  const assets = value.assets as MediaAsset[];
  const ids = assets.map((asset) => asset.id);
  if (new Set(ids).size !== ids.length) return false;
  const slots = value.slots;
  if (
    !isRecord(slots) ||
    !sameKeys(slots, MEDIA_SLOTS) ||
    !MEDIA_SLOTS.every(
      (name) => slots[name] === null || typeof slots[name] === "string",
    )
  ) {
    return false;
  }
  return MEDIA_SLOTS.every((name) => {
    const id = slots[name];
    if (typeof id !== "string") return true;
    const asset = assets.find((item) => item.id === id);
    if (asset === undefined) return true;
    const provenance = generatedOf(asset);
    return (
      provenance === null ||
      (provenance.revisionId === revisionId && provenance.beat === name)
    );
  });
}
