// US-001 — read one pinned saved review target from the fixed loopback API.
// The listener accepts one immutable target at startup and reads only the
// pinned Post revisions or Video job review, projecting a small read-only
// phone view that never relays upstream internals.

/** The one upstream origin every review read uses. */
export const API_ORIGIN = "http://127.0.0.1:8080";
/** The per-call upstream deadline. */
export const READ_TIMEOUT_MS = 10_000;
/** The signed 32-bit maximum a cut feedback position may carry. */
export const MAX_POSITION_MS = 2_147_483_647;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MESSAGES = {
  400: "The review target was rejected",
  404: "The review target was not found",
  409: "The review target does not match the saved head",
  503: "The review target is unavailable",
};

/** A sanitized read failure carrying only the HTTP status to answer with. */
export class ReviewError extends Error {
  constructor(status) {
    super(MESSAGES[status] ?? MESSAGES[503]);
    this.name = "ReviewError";
    this.status = status;
  }
}

const fail = (status = 503) => {
  throw new ReviewError(status);
};

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isUuid = (value) => typeof value === "string" && UUID.test(value);

const sameId = (left, right) =>
  typeof left === "string" &&
  typeof right === "string" &&
  left.toLowerCase() === right.toLowerCase();

/** The immutable identity of one launch target, with canonical UUIDs. */
export function validateTarget(target) {
  if (!isRecord(target)) fail();
  const { kind, topicId, revisionId, jobId } = target;
  if (kind !== "Post" && kind !== "Video") fail();
  if (!isUuid(topicId) || !isUuid(revisionId)) fail();
  if (kind === "Post") {
    if (jobId !== undefined && jobId !== null) fail();
    return Object.freeze({
      kind,
      topicId: topicId.toLowerCase(),
      revisionId: revisionId.toLowerCase(),
    });
  }
  if (!isUuid(jobId)) fail();
  return Object.freeze({
    kind,
    topicId: topicId.toLowerCase(),
    revisionId: revisionId.toLowerCase(),
    jobId: jobId.toLowerCase(),
  });
}

/** Reads one stored editorial outcome, or null when the head is Draft. */
function readEditorial(raw) {
  if (raw === undefined) return null;
  if (!isRecord(raw)) fail();
  const { status, note, positionMs } = raw;
  if (status === "In review" || status === "Approved") {
    if (note !== undefined || positionMs !== undefined) fail();
    return Object.freeze({ status });
  }
  if (status === "Changes requested") {
    if (positionMs !== undefined || !isNote(note)) fail();
    return Object.freeze({ status, note });
  }
  fail();
}

/** A stored change note: 1 to 500 well-formed Unicode code points, nonblank. */
function isNote(value) {
  if (typeof value !== "string" || value.includes("\0")) return false;
  if (!isWellFormedUnicode(value)) return false;
  const points = Array.from(value).length;
  return points >= 1 && points <= 500 && value.trim().length > 0;
}

function isWellFormedUnicode(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** A saved revision text: 1 to 4000 well-formed Unicode code points, nonblank. */
function isRevisionText(value) {
  if (typeof value !== "string" || value.includes("\0")) return false;
  if (!isWellFormedUnicode(value)) return false;
  const points = Array.from(value).length;
  return points >= 1 && points <= 4000 && value.trim().length > 0;
}

/** Validates and normalizes the one saved head the target points at. */
export function projectRevisionHead(target, view) {
  const pinned = validateTarget(target);
  if (!isRecord(view)) fail();
  if (!sameId(view.topicId, pinned.topicId)) fail();
  if (view.kind !== pinned.kind) fail();
  if (!Array.isArray(view.history)) fail();
  if (view.history.length === 0) fail(409);
  const head = view.history[0];
  if (!isRecord(head) || !isRecord(head.revision)) fail();
  const revision = head.revision;
  if (!isUuid(revision.id)) fail();
  if (!sameId(revision.id, pinned.revisionId)) fail(409);
  if (!isUuid(revision.topicId) || !sameId(revision.topicId, pinned.topicId)) {
    fail();
  }
  if (revision.kind !== pinned.kind) fail();
  if (!isUuid(revision.snapshotId)) fail();
  if (!Number.isSafeInteger(revision.version) || revision.version < 1) fail();
  if (!isRevisionText(revision.text)) fail();
  if (typeof head.needsReview !== "boolean") fail();
  const editorial = readEditorial(head.editorial);
  return Object.freeze({
    kind: pinned.kind,
    topicId: pinned.topicId,
    revisionId: pinned.revisionId,
    version: revision.version,
    text: revision.text,
    needsReview: head.needsReview,
    editorial,
  });
}

function postFromHead(head) {
  const editorial = head.editorial ?? Object.freeze({ status: "Draft" });
  const blockedBy = head.needsReview ? "evidence" : null;
  return Object.freeze({
    kind: "Post",
    topicId: head.topicId,
    revisionId: head.revisionId,
    version: head.version,
    text: head.text,
    editorial,
    canDecide: blockedBy === null && editorial.status === "In review",
    blockedBy,
  });
}

/** Projects one saved Post head as the phone read-only view. */
export function projectPost(target, view) {
  return postFromHead(projectRevisionHead(target, view));
}

/** The six V18 blockers in their documented priority order. */
const CUT_BLOCKERS = new Set([
  "archived",
  "superseded",
  "evidence",
  "script",
  "inputs",
  "artifacts",
]);

/** Reads one recorded cut decision, or null while the cut is undecided. */
function readCutDecision(raw) {
  if (raw === null) return null;
  if (!isRecord(raw)) fail();
  const { status, note, positionMs } = raw;
  if (status === "Approved") {
    if (note !== undefined || positionMs !== undefined) fail();
    return Object.freeze({ status: "Approved" });
  }
  if (status === "Changes requested") {
    if (!isNote(note)) fail();
    if (
      typeof positionMs !== "number" ||
      !Number.isInteger(positionMs) ||
      positionMs < 0 ||
      positionMs > MAX_POSITION_MS
    ) {
      fail();
    }
    return Object.freeze({ status: "Changes requested", note, positionMs });
  }
  fail();
}

/** Validates one cut review read against the pinned Video target. */
export function projectCut(target, head, review) {
  const pinned = validateTarget(target);
  if (pinned.kind !== "Video") fail();
  if (!isRecord(review)) fail();
  if (!sameId(review.topicId, pinned.topicId)) fail();
  if (!sameId(review.revisionId, pinned.revisionId)) fail();
  if (!sameId(review.jobId, pinned.jobId)) fail();
  const { blockedBy, canDecide, canExport } = review;
  if (blockedBy !== null && !CUT_BLOCKERS.has(blockedBy)) fail();
  if (typeof canDecide !== "boolean" || typeof canExport !== "boolean") fail();
  const decision = readCutDecision(review.decision);
  const unblocked = blockedBy === null;
  const decided = decision !== null;
  const approved = decision !== null && decision.status === "Approved";
  if (canDecide !== (unblocked && !decided)) fail();
  if (canExport !== (unblocked && approved)) fail();
  const scriptStatus = head.editorial === null ? "Draft" : head.editorial.status;
  if (head.needsReview) {
    if (
      blockedBy !== "archived" &&
      blockedBy !== "superseded" &&
      blockedBy !== "evidence"
    ) {
      fail();
    }
  } else if (blockedBy === "evidence") {
    fail();
  }
  if (scriptStatus !== "Approved") {
    if (
      blockedBy !== "archived" &&
      blockedBy !== "superseded" &&
      blockedBy !== "evidence" &&
      blockedBy !== "script"
    ) {
      fail();
    }
  } else if (blockedBy === "script") {
    fail();
  }
  return Object.freeze({
    kind: "Video",
    topicId: pinned.topicId,
    revisionId: pinned.revisionId,
    version: head.version,
    jobId: pinned.jobId,
    scriptStatus,
    decision,
    canDecide,
    blockedBy,
  });
}

/**
 * Builds one reader over an injected transport. Production uses the global
 * Node fetch; tests inject synthetic API responses and a shorter timeout.
 */
export function createReader(options = {}) {
  const transport = options.transport ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS;
  const limit =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : READ_TIMEOUT_MS;

  async function getData(url) {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ReviewError(503));
      }, limit);
    });
    try {
      const response = await Promise.race([
        transport(url, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
        }),
        deadline,
      ]);
      if (!response || typeof response.status !== "number") fail();
      if (
        response.status === 400 ||
        response.status === 404 ||
        response.status === 409
      ) {
        fail(response.status);
      }
      if (response.status !== 200) fail();
      const text = await Promise.race([response.text(), deadline]);
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        fail();
      }
      if (!isRecord(payload) || payload.ret !== 0) fail();
      return payload.data;
    } catch (error) {
      if (error instanceof ReviewError) throw error;
      fail();
    } finally {
      clearTimeout(timer);
    }
  }

  return async function readTarget(target) {
    const pinned = validateTarget(target);
    const revisionsUrl = `${API_ORIGIN}/topics/${pinned.topicId}/outputs/${pinned.kind}/revisions`;
    const view = await getData(revisionsUrl);
    const head = projectRevisionHead(pinned, view);
    if (pinned.kind === "Post") return postFromHead(head);
    const reviewUrl = `${API_ORIGIN}/topics/${pinned.topicId}/outputs/Video/revisions/${pinned.revisionId}/previews/${pinned.jobId}/review`;
    const review = await getData(reviewUrl);
    return projectCut(pinned, head, review);
  };
}

const defaultReader = createReader();

/** Reads the one pinned target from the fixed loopback API. */
export function readTarget(target) {
  return defaultReader(target);
}
