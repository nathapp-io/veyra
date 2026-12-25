// US-004 — pinned cut playback and captions for one immutable review target.
// Both media paths sit behind the listener's existing guards and read only the
// exact cut job named at startup from the fixed loopback API: no browser
// header, query or path is forwarded, at most one validated single-byte Range,
// and every upstream answer is checked before a response byte is written.
import {
  API_ORIGIN,
  READ_TIMEOUT_MS,
  ReviewError,
  validateTarget,
} from "./target.mjs";

/** The two media paths one Video launch serves. */
export const MEDIA_KINDS = Object.freeze(["video", "captions"]);

/** The one upstream deadline for a media call, in milliseconds. */
export const MEDIA_TIMEOUT_MS = READ_TIMEOUT_MS;

/** The exact content type of each media answer the phone receives. */
export const VIDEO_TYPE = "video/mp4";
export const CAPTIONS_TYPE = "text/vtt; charset=utf-8";

const MESSAGES = {
  400: "The review media request was rejected",
  404: "The review media was not found",
  409: "The review cut is not available",
  503: "The review media is unavailable",
};

/** A sanitized media failure carrying only the HTTP status to answer with. */
export class PlaybackError extends ReviewError {
  constructor(status) {
    super(status);
    this.name = "PlaybackError";
    this.message = MESSAGES[status] ?? MESSAGES[503];
  }
}

const RANGE = /^bytes=(\d*)-(\d*)$/;
const CONTENT_RANGE = /^bytes (\d+)-(\d+)\/(\d+)$/;
const UNSATISFIED_RANGE = /^bytes \*\/(\d+)$/;
const DIGITS = /^\d+$/;

/**
 * The one Range value that may be forwarded upstream, or null when the client
 * header must be ignored. Only a single `bytes` range in its bounded, open or
 * suffix form is understood: another unit, a list, a reversed or malformed
 * specifier yields the whole media, exactly as the API's own planner does.
 */
export function forwardableRange(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value.length === 0 || value.length > 64) return null;
  const match = RANGE.exec(value);
  if (match === null) return null;
  const [, first, last] = match;
  if (first === "" && last === "") return null;
  if (first === "") return value;
  // A bounded range whose last byte precedes its first is not a range.
  if (last !== "" && Number(last) < Number(first)) return null;
  return value;
}

function rangeSpec(requested) {
  const [, first, last] = RANGE.exec(requested);
  if (first === "") return { kind: "suffix", length: Number(last) };
  if (last === "") return { kind: "open", start: Number(first) };
  return { kind: "bounded", start: Number(first), end: Number(last) };
}

/**
 * Whether one upstream `Content-Range` really answers the range we asked for:
 * a bounded request returns exactly its span clamped to the last byte, an open
 * request runs from its first byte to the last, and a suffix request starts
 * exactly one suffix back. Any other span is a lie and is refused.
 */
function rangeAnswerMatches(requested, start, end, total) {
  if (![start, end, total].every((value) => Number.isSafeInteger(value))) {
    return false;
  }
  if (start < 0 || end < start || total <= end) return false;
  const spec = rangeSpec(requested);
  if (spec.kind === "bounded") {
    return start === spec.start && end === Math.min(spec.end, total - 1);
  }
  if (spec.kind === "open") return start === spec.start && end === total - 1;
  if (!Number.isSafeInteger(spec.length)) return start === 0 && end === total - 1;
  return end === total - 1 && start === Math.max(0, total - spec.length);
}

/** Whether an upstream content type is exactly the media type of this path. */
function mediaTypeOk(kind, raw) {
  if (typeof raw !== "string") return false;
  const parts = raw.split(";").map((part) => part.trim());
  if (kind === "video") return parts[0].toLowerCase() === VIDEO_TYPE;
  if (parts[0].toLowerCase() !== "text/vtt") return false;
  for (const parameter of parts.slice(1)) {
    if (parameter === "") continue;
    const [name, ...rest] = parameter.split("=");
    if (name.trim().toLowerCase() !== "charset") return false;
    const value = rest.join("=").trim().replace(/^"|"$/g, "").toLowerCase();
    if (value !== "utf-8") return false;
  }
  return true;
}

/**
 * Builds one media opener over an injected transport. Production uses the
 * global Node fetch; tests inject synthetic API answers and a shorter
 * deadline. Every answer is validated before anything is relayed, and the
 * opened body is read one chunk at a time behind an idle deadline.
 */
export function createPlayback(options = {}) {
  const transport = options.transport ?? globalThis.fetch;
  if (typeof transport !== "function") {
    throw new Error("Invalid media transport");
  }
  const rawLimit = options.timeoutMs ?? MEDIA_TIMEOUT_MS;
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : MEDIA_TIMEOUT_MS;

  /**
   * Opens the one pinned artifact of this launch. The result carries the HTTP
   * status and headers to answer with, a chunk reader for a successful body
   * and a cancel hook that stops the upstream read.
   */
  async function openMedia(target, kind, rangeHeader, hooks = {}) {
    const pinned = validateTarget(target);
    if (pinned.kind !== "Video" || !MEDIA_KINDS.includes(kind)) {
      throw new PlaybackError(404);
    }
    const requested = kind === "video" ? forwardableRange(rangeHeader) : null;
    const url =
      `${API_ORIGIN}/topics/${pinned.topicId}/outputs/Video/revisions/` +
      `${pinned.revisionId}/previews/${pinned.jobId}/${kind}`;

    const controller = new AbortController();
    const external = hooks.signal;
    let stopReader = () => {};
    const halt = () => {
      if (!controller.signal.aborted) controller.abort();
      stopReader();
    };
    const onExternalAbort = () => halt();
    if (external) {
      if (external.aborted) controller.abort();
      else external.addEventListener("abort", onExternalAbort, { once: true });
    }
    const detach = () => {
      if (external && typeof external.removeEventListener === "function") {
        external.removeEventListener("abort", onExternalAbort);
      }
    };

    // Only the one validated Range value crosses to the fixed API: no cookie,
    // authorization, forwarding or other client header is ever relayed.
    const init = {
      method: "GET",
      redirect: "manual",
      headers: requested === null ? {} : { range: requested },
      signal: controller.signal,
    };

    let response;
    let timer = null;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          halt();
          reject(new PlaybackError(503));
        }, limit);
      });
      response = await Promise.race([transport(url, init), deadline]);
    } catch {
      detach();
      throw new PlaybackError(503);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }

    const headers = response?.headers;
    const readHeader = (name) => {
      if (!headers || typeof headers.get !== "function") return null;
      const value = headers.get(name);
      return typeof value === "string" ? value.trim() : null;
    };
    const discard = () => {
      detach();
      try {
        const body = response?.body;
        if (body && typeof body.cancel === "function") {
          const pending = body.cancel();
          if (pending && typeof pending.catch === "function") pending.catch(() => {});
        }
      } catch {
        // A body that is already gone needs no cancellation.
      }
    };
    const reject = () => {
      discard();
      throw new PlaybackError(503);
    };

    const status = response?.status;
    if (typeof status !== "number") reject();
    if (status === 400 || status === 404 || status === 409) {
      discard();
      throw new PlaybackError(status);
    }
    if (status !== 200 && status !== 206 && status !== 416) {
      // A redirect, an upstream error or any other status is never relayed.
      reject();
    }

    if (status === 416) {
      // A 416 only ever answers a range we forwarded, and it names the length
      // the phone needs; the API's own error body is dropped unread.
      const unsatisfied = UNSATISFIED_RANGE.exec(readHeader("content-range") ?? "");
      if (requested === null || unsatisfied === null) reject();
      const total = Number(unsatisfied[1]);
      if (!Number.isSafeInteger(total) || total < 0) reject();
      const acceptRanges = readHeader("accept-ranges");
      if (acceptRanges !== null && acceptRanges.toLowerCase() !== "bytes") {
        reject();
      }
      discard();
      return {
        status: 416,
        headers: {
          "accept-ranges": "bytes",
          "content-range": `bytes */${total}`,
        },
        read: async () => ({ done: true, value: undefined }),
        cancel() {},
      };
    }

    const typeOk = mediaTypeOk(kind, readHeader("content-type"));
    if (!typeOk) reject();
    if (kind === "video") {
      const acceptRanges = readHeader("accept-ranges");
      if (acceptRanges === null || acceptRanges.toLowerCase() !== "bytes") {
        reject();
      }
    }

    const out = {
      status,
      headers: { "content-type": kind === "video" ? VIDEO_TYPE : CAPTIONS_TYPE },
      read: null,
      cancel: null,
    };
    if (kind === "video") out.headers["accept-ranges"] = "bytes";

    if (status === 206) {
      // A partial answer is believed only when its own metadata matches both
      // the request and its declared length.
      if (requested === null) reject();
      const match = CONTENT_RANGE.exec(readHeader("content-range") ?? "");
      if (match === null) reject();
      const start = Number(match[1]);
      const end = Number(match[2]);
      const total = Number(match[3]);
      if (!rangeAnswerMatches(requested, start, end, total)) reject();
      const length = readHeader("content-length");
      if (length === null || !DIGITS.test(length)) reject();
      if (Number(length) !== end - start + 1) reject();
      out.headers["content-range"] = `bytes ${start}-${end}/${total}`;
      out.headers["content-length"] = String(end - start + 1);
    } else {
      const length = readHeader("content-length");
      if (length !== null) {
        if (!DIGITS.test(length)) reject();
        const total = Number(length);
        if (!Number.isSafeInteger(total)) reject();
        out.headers["content-length"] = String(total);
      }
    }

    const body = response.body;
    if (!body || typeof body.getReader !== "function") reject();
    const reader = body.getReader();
    let finished = false;
    stopReader = () => {
      if (finished) return;
      finished = true;
      try {
        const pending = reader.cancel();
        if (pending && typeof pending.catch === "function") pending.catch(() => {});
      } catch {
        // A reader that is already closed needs no cancellation.
      }
    };
    out.cancel = () => {
      halt();
    };
    out.read = async () => {
      if (finished) return { done: true, value: undefined };
      let idle = null;
      const stalled = new Promise((_, rejectIdle) => {
        idle = setTimeout(() => {
          halt();
          rejectIdle(new PlaybackError(503));
        }, limit);
      });
      try {
        const next = await Promise.race([reader.read(), stalled]);
        if (next.done) {
          finished = true;
          detach();
          return { done: true, value: undefined };
        }
        return { done: false, value: next.value };
      } catch (error) {
        finished = true;
        detach();
        throw error instanceof PlaybackError ? error : new PlaybackError(503);
      } finally {
        if (idle !== null) clearTimeout(idle);
      }
    };
    return out;
  }

  return { openMedia };
}

const defaultPlayback = createPlayback();

/** Opens the one pinned artifact of a launch from the fixed loopback API. */
export function openMedia(target, kind, rangeHeader, hooks) {
  return defaultPlayback.openMedia(target, kind, rangeHeader, hooks);
}
