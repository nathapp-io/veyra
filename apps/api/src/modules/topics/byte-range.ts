/** What one Range header asks of a video of a known length. */
export type VideoRangePlan =
  | { readonly kind: "full" }
  | { readonly kind: "partial"; readonly start: number; readonly end: number }
  | { readonly kind: "unsatisfiable" };

/**
 * Plans one single byte range of a video. Only the `bytes` unit in its single
 * range form is understood: an unknown unit, a list of ranges or a malformed
 * specifier is ignored, so the whole video is served. A syntactically valid
 * range that starts past the end, or a zero suffix, can never be satisfied.
 */
export function planVideoRange(header: string, length: number): VideoRangePlan {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return { kind: "full" };
  const [, first, last] = match;
  if (first === "" && last === "") return { kind: "full" };
  if (first === "") {
    // A suffix range: the last N bytes, or the whole video when N exceeds it.
    const suffix = Number(last);
    if (!Number.isSafeInteger(suffix)) return { kind: "full" };
    if (suffix === 0 || length === 0) return { kind: "unsatisfiable" };
    return { kind: "partial", start: Math.max(0, length - suffix), end: length - 1 };
  }
  const start = Number(first);
  if (!Number.isSafeInteger(start)) return { kind: "unsatisfiable" };
  if (start >= length) return { kind: "unsatisfiable" };
  if (last === "") return { kind: "partial", start, end: length - 1 };
  const end = Number(last);
  if (!Number.isSafeInteger(end)) {
    // A decimal end past the safe-integer range is larger than any stored
    // video, so it clamps to the last byte like any oversized end.
    return { kind: "partial", start, end: length - 1 };
  }
  // A range whose last position precedes its first is not a range: ignore it.
  if (end < start) return { kind: "full" };
  return { kind: "partial", start, end: Math.min(end, length - 1) };
}
