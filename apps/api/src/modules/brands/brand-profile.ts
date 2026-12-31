import type { Brand, BrandGuide, BrandInput, BrandProfile, BrandUpdate } from "@veyra/contracts";

export const BRAND_LIMITS = {
  brands: 50, name: 80, voice: 600, readers: 300, avoidTopics: 300,
  examples: 5, example: 1000, avoidWords: 30, avoidWord: 60, hashtags: 10, hashtag: 60,
} as const;

/** Refused without a change: a stale revision, a taken name or a full list. */
export interface BrandConflict { readonly conflict: true }

/** A topic named a brand that is not stored. */
export class UnknownBrandError extends Error {
  constructor() {
    super("Unknown brand");
    this.name = "UnknownBrandError";
  }
}

/** The brand methods of the topic store. Both stores behave the same. */
export interface BrandStore {
  /** Oldest first. */
  listBrands(): Promise<Brand[]>;
  readBrand(id: string): Promise<BrandProfile | null>;
  createBrand(input: BrandInput): Promise<Brand | BrandConflict>;
  /** Null for a missing brand. */
  saveBrand(id: string, update: BrandUpdate): Promise<Brand | BrandConflict | null>;
  /** Its topics continue without a brand. False for a missing brand. */
  deleteBrand(id: string): Promise<boolean>;
}

const GUIDE_KEYS = ["avoidTopics", "avoidWords", "examples", "readers", "voice"];
const LINE_BREAK = /[\r\n\u2028\u2029]/;

/** One form of a name for comparison, whatever its case or width. */
export const brandNameKey = (name: string) => name.normalize("NFKC").toLowerCase();

function clean(value: unknown, max: number, line = false): string | null {
  if (typeof value !== "string" || value.includes("\0") || !value.isWellFormed()) return null;
  const text = value.trim();
  return [...text].length > max || (line && LINE_BREAK.test(text)) ? null : text;
}
function cleanList(value: unknown, count: number, max: number, line = false): string[] | null {
  // Blank and repeated entries are dropped before counting, but the raw list stays bounded.
  if (!Array.isArray(value) || value.length > 200) return null;
  const kept = new Map<string, string>();
  for (const item of value) {
    const text = clean(item, max, line);
    if (text === null) return null;
    const key = line ? brandNameKey(text) : text;
    if (text !== "" && !kept.has(key)) kept.set(key, text);
  }
  return kept.size > count ? null : [...kept.values()];
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const hasKeys = (value: Record<string, unknown>, extra: string) =>
  Object.keys(value).filter(key => key !== "hashtags").sort().join() === [...GUIDE_KEYS, extra].sort().join();

const HASHTAG = /^#(?=[\p{N}_]*\p{L})[\p{L}\p{M}\p{N}_]+$/u;
/** Undefined without any, null for a list that is not hashtags. */
function cleanHashtags(value: unknown): string[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 200) return null;
  const tags = cleanList(value.map((item: unknown) => typeof item === "string" && item.trim() ? "#" + item.trim().replace(/^#/, "") : item),
    BRAND_LIMITS.hashtags, BRAND_LIMITS.hashtag, true);
  if (tags === null || !tags.every(tag => HASHTAG.test(tag))) return null;
  return tags.length ? tags : undefined;
}

function brandGuide(value: Record<string, unknown>): BrandGuide | null {
  const voice = clean(value.voice, BRAND_LIMITS.voice);
  const readers = clean(value.readers, BRAND_LIMITS.readers);
  const avoidTopics = clean(value.avoidTopics, BRAND_LIMITS.avoidTopics);
  const examples = cleanList(value.examples, BRAND_LIMITS.examples, BRAND_LIMITS.example);
  const avoidWords = cleanList(value.avoidWords, BRAND_LIMITS.avoidWords, BRAND_LIMITS.avoidWord, true);
  const hashtags = cleanHashtags(value.hashtags);
  return voice === null || readers === null || avoidTopics === null || examples === null || avoidWords === null || hashtags === null
    ? null : { voice, readers, examples, avoidWords, avoidTopics, ...(hashtags ? { hashtags } : {}) };
}

/** The normalized new brand, or null for anything outside the limits. */
export function brandInput(value: unknown): BrandInput | null {
  if (!record(value) || !hasKeys(value, "name")) return null;
  const name = clean(value.name, BRAND_LIMITS.name, true);
  const guide = brandGuide(value);
  return !name || guide === null ? null : { name, ...guide };
}

/** The normalized edit with its expected revision, or null when it is unusable. */
export function brandUpdate(value: unknown): BrandUpdate | null {
  if (!record(value) || !hasKeys(value, "revision")) return null;
  const guide = brandGuide(value);
  return guide === null || !Number.isSafeInteger(value.revision) || (value.revision as number) < 1
    ? null : { revision: value.revision as number, ...guide };
}

/** Only the guide's own fields, copied, so no other value is ever stored. */
export const guideOf = ({ voice, readers, examples, avoidWords, avoidTopics, hashtags }: BrandGuide): BrandGuide =>
  ({ voice, readers, examples: [...examples], avoidWords: [...avoidWords], avoidTopics,
    ...(hashtags?.length ? { hashtags: [...hashtags] } : {}) });
