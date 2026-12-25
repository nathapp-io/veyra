// US-002 — submit one exact decision on one pinned review target.
// The phone body is validated here, before the fixed loopback API is asked
// anything, and exactly one upstream write is attempted. The answer is the
// confirmed read-only projection that the phone may display.
import {
  API_ORIGIN,
  MAX_POSITION_MS,
  READ_TIMEOUT_MS,
  ReviewError,
  projectCut,
  projectPost,
  projectRevisionHead,
  validateTarget,
} from "./target.mjs";

/** The longest note a feedback decision may carry, in Unicode code points. */
const MAX_NOTE_CODE_POINTS = 500;

const MESSAGES = {
  400: "The decision was rejected",
  404: "The review target was not found",
  409: "The review target does not match the saved head",
  503: "The decision outcome is unavailable",
};

/**
 * A sanitized decision failure. It keeps the review error contract of the
 * reader — a `status` to answer with and a message that never carries an
 * upstream body — so a listener handles reads and writes the same way.
 */
export class DecisionError extends ReviewError {
  constructor(status) {
    super(status);
    this.name = "DecisionError";
    this.message = MESSAGES[status] ?? MESSAGES[503];
  }
}

const fail = (status = 503) => {
  throw new DecisionError(status);
};

const badRequest = () => fail(400);

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether every UTF-16 code unit belongs to a well-formed code point pair. */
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

/**
 * A feedback note: well-formed Unicode without NUL, one to five hundred
 * Unicode code points and nonblank after trimming. A Post note is counted
 * before trimming, a cut note after it, so the caller says which.
 */
function noteText(value, countTrimmed) {
  if (
    typeof value !== "string" ||
    value.includes("\u0000") ||
    !isWellFormedUnicode(value)
  ) {
    badRequest();
  }
  const trimmed = value.trim();
  const counted = countTrimmed ? trimmed : value;
  const points = Array.from(counted).length;
  if (points < 1 || points > MAX_NOTE_CODE_POINTS || trimmed.length === 0) {
    badRequest();
  }
  return trimmed;
}

/** An object with exactly these own keys, and nothing else. */
function onlyKeys(value, keys) {
  if (!isRecord(value)) badRequest();
  if (
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  ) {
    badRequest();
  }
  return value;
}

/**
 * The exact Post decision body a phone may send: approval with no other
 * field, or feedback carrying a note. A caller-supplied revision, timestamp
 * or extra field, an In review submission or an array is a 400.
 */
function postDecision(body) {
  if (!isRecord(body)) badRequest();
  const { status } = body;
  if (status === "Approved") {
    onlyKeys(body, ["status"]);
    return Object.freeze({ status: "Approved" });
  }
  if (status === "Changes requested") {
    onlyKeys(body, ["status", "note"]);
    return Object.freeze({
      status: "Changes requested",
      note: noteText(body.note, false),
    });
  }
  badRequest();
}

/** Whether a confirmed Post editorial is exactly the submitted decision. */
function samePostOutcome(editorial, decision) {
  if (editorial.status !== decision.status) return false;
  if (decision.status !== "Changes requested") return true;
  return editorial.note === decision.note;
}

/**
 * The exact cut decision body a phone may send: approval with no other field,
 * or feedback whose trimmed note counts one to five hundred code points and
 * whose position is an integer inside the stored signed 32-bit millisecond
 * range. Whether the position lies inside the caption timeline is the API's
 * decision and comes back as its own 400.
 */
function cutDecision(body) {
  if (!isRecord(body)) badRequest();
  const { status } = body;
  if (status === "Approved") {
    onlyKeys(body, ["status"]);
    return Object.freeze({ status: "Approved" });
  }
  if (status === "Changes requested") {
    onlyKeys(body, ["status", "note", "positionMs"]);
    const note = noteText(body.note, true);
    const positionMs = body.positionMs;
    if (
      typeof positionMs !== "number" ||
      !Number.isInteger(positionMs) ||
      positionMs < 0 ||
      positionMs > MAX_POSITION_MS
    ) {
      badRequest();
    }
    return Object.freeze({ status: "Changes requested", note, positionMs });
  }
  badRequest();
}

/** Whether a confirmed cut decision is exactly the submitted decision. */
function sameCutOutcome(recorded, decision) {
  if (recorded === null || recorded.status !== decision.status) return false;
  if (decision.status !== "Changes requested") return true;
  return (
    recorded.note === decision.note && recorded.positionMs === decision.positionMs
  );
}

/**
 * Builds one submitter over an injected transport. Production uses the global
 * Node fetch; tests inject synthetic API responses and a shorter timeout. Each
 * upstream call gets its own ten-second deadline, never follows a redirect and
 * is attempted once: a lost answer stays a failure the listener must recover
 * from with an explicit read.
 */
export function createSubmitter(options = {}) {
  const transport = options.transport ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS;
  const limit =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : READ_TIMEOUT_MS;

  async function request(url, init, expectedStatus) {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new DecisionError(503));
      }, limit);
    });
    try {
      const response = await Promise.race([
        transport(url, { ...init, redirect: "manual", signal: controller.signal }),
        deadline,
      ]);
      if (!response || typeof response.status !== "number") fail(503);
      // An upstream rejection keeps its own meaning; nothing else is relayed.
      if (
        response.status === 400 ||
        response.status === 404 ||
        response.status === 409
      ) {
        fail(response.status);
      }
      if (response.status !== expectedStatus) fail(503);
      const text = await Promise.race([response.text(), deadline]);
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        fail(503);
      }
      if (!isRecord(payload) || payload.ret !== 0) fail(503);
      return payload.data;
    } catch (error) {
      if (error instanceof ReviewError) throw error;
      fail(503);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The only header a decision write carries; no browser header is relayed. */
  const jsonHeaders = { "content-type": "application/json" };

  async function submitPost(pinned, body) {
    const decision = postDecision(body);
    const data = await request(
      `${API_ORIGIN}/topics/${pinned.topicId}/outputs/Post/decisions`,
      {
        method: "POST",
        headers: { ...jsonHeaders },
        body: JSON.stringify({ revisionId: pinned.revisionId, ...decision }),
      },
      201,
    );
    let projection;
    try {
      projection = projectPost(pinned, data);
    } catch {
      fail(503);
    }
    if (!samePostOutcome(projection.editorial, decision)) fail(503);
    return projection;
  }

  async function submitCut(pinned, body) {
    const decision = cutDecision(body);
    // The pinned read verifies the head this launch was created for and holds
    // the version and script status the write acknowledgement cannot carry.
    const view = await request(
      `${API_ORIGIN}/topics/${pinned.topicId}/outputs/Video/revisions`,
      { method: "GET" },
      200,
    );
    const head = projectRevisionHead(pinned, view);
    const data = await request(
      `${API_ORIGIN}/topics/${pinned.topicId}/outputs/Video/revisions/${pinned.revisionId}/previews/${pinned.jobId}/review`,
      {
        method: "POST",
        headers: { ...jsonHeaders },
        body: JSON.stringify(decision),
      },
      201,
    );
    let projection;
    try {
      projection = projectCut(pinned, head, data);
    } catch {
      fail(503);
    }
    if (!sameCutOutcome(projection.decision, decision)) fail(503);
    return projection;
  }

  /** Submits one exact decision for the pinned target, once. */
  return async function submit(target, body) {
    const pinned = validateTarget(target);
    if (pinned.kind === "Post") return submitPost(pinned, body);
    return submitCut(pinned, body);
  };
}

const defaultSubmitter = createSubmitter();

/** Submits one exact decision for the pinned target to the fixed loopback API. */
export function submitDecision(target, body) {
  return defaultSubmitter(target, body);
}
