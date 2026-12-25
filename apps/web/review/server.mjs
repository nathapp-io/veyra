// US-003 — the private review listener for one immutable pinned target.
// It is a dedicated, opt-in Node HTTP server on 127.0.0.1 that serves only a
// generic pairing page, one pinned projection, one exact decision write and,
// since US-004, the pinned cut's own playback and captions.
// Every upstream call goes through the US-001 reader, the US-002 writer or the
// US-004 media opener, so browser credentials, paths, queries and headers
// never leave the listener.
import http from "node:http";
import { readFileSync } from "node:fs";
import { randomBytes as nodeRandomBytes, timingSafeEqual } from "node:crypto";

import {
  MAX_POSITION_MS,
  ReviewError,
  createReader,
  readTarget as defaultReadTarget,
  validateTarget,
} from "./target.mjs";
import {
  createSubmitter,
  submitDecision as defaultSubmitDecision,
} from "./decision.mjs";
import { createPlayback } from "./playback.mjs";

/** The one loopback host and port the listener binds by default. */
export const REVIEW_HOST = "127.0.0.1";
export const REVIEW_PORT = 8090;
/** One launch serves one immutable target for thirty minutes. */
export const SESSION_TTL_MS = 30 * 60 * 1000;
/** The largest write body a phone may send. */
export const MAX_BODY_BYTES = 16 * 1024;
/** The single host-only review cookie name. */
export const COOKIE_NAME = "__Host-veyra-review";

/** Five wrong codes close pairing until the process restarts. */
const MAX_PAIR_ATTEMPTS = 5;

/** Headers every reply carries, errors included. */
export const PRIVACY_HEADERS = Object.freeze({
  "cache-control": "no-store",
  "cross-origin-resource-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy":
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
});

const ERROR_MESSAGES = Object.freeze({
  400: "The review request was invalid.",
  401: "The review session is not authorized.",
  403: "The review request is not allowed from this origin.",
  404: "Not found.",
  409: "The review state does not allow this request.",
  413: "The review request body is too large.",
  415: "The review request must be JSON.",
  416: "The requested range is not satisfiable.",
  503: "The review service is unavailable.",
});

const EDITORIAL_STATUSES = new Set([
  "Draft",
  "In review",
  "Approved",
  "Changes requested",
]);

const CUT_BLOCKERS = new Set([
  "archived",
  "superseded",
  "evidence",
  "script",
  "inputs",
  "artifacts",
]);

const ASSET_TYPES = Object.freeze({
  html: "text/html; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
});

/** The fixed local assets one listener serves, read once per process. */
let phoneAssets = null;
function loadPhoneAssets() {
  if (phoneAssets === null) {
    phoneAssets = Object.freeze({
      html: readFileSync(new URL("./phone.html", import.meta.url), "utf8"),
      mjs: readFileSync(new URL("./phone.mjs", import.meta.url), "utf8"),
      css: readFileSync(new URL("./phone.css", import.meta.url), "utf8"),
    });
  }
  return phoneAssets;
}

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const sameId = (value, expected) =>
  typeof value === "string" && value.toLowerCase() === expected.toLowerCase();

/**
 * Validates the operator-supplied external HTTPS origin. It must be exactly a
 * scheme and host (with an optional port and one trailing slash), never a
 * path, query, fragment or credentials. Returns the normalized origin with
 * one trailing slash, or null when it is not usable.
 */
export function parseReviewOrigin(raw) {
  if (typeof raw !== "string" || raw.length === 0) return null;
  if (raw !== raw.trim() || /\s/.test(raw)) return null;
  if (/[?#\\]/.test(raw)) return null;
  if (!/^https:\/\/[^/?#\\\s]+\/?$/i.test(raw)) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (!url.hostname) return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.search !== "" || url.hash !== "") return null;
  if (url.pathname !== "/") return null;
  return `${url.origin}/`;
}

function pickEditorial(raw) {
  if (!isRecord(raw)) return null;
  const { status } = raw;
  if (!EDITORIAL_STATUSES.has(status)) return null;
  if (status === "Changes requested") {
    if (typeof raw.note !== "string") return null;
    return Object.freeze({ status, note: raw.note });
  }
  return Object.freeze({ status });
}

function pickDecision(raw) {
  if (!isRecord(raw)) return null;
  const { status } = raw;
  if (status === "Approved") return Object.freeze({ status });
  if (status === "Changes requested") {
    if (typeof raw.note !== "string") return null;
    if (
      typeof raw.positionMs !== "number" ||
      !Number.isInteger(raw.positionMs) ||
      raw.positionMs < 0 ||
      raw.positionMs > MAX_POSITION_MS
    ) {
      return null;
    }
    return Object.freeze({
      status,
      note: raw.note,
      positionMs: raw.positionMs,
    });
  }
  return null;
}

/**
 * Validates one read projection against the pinned target and copies only the
 * documented phone fields. Undocumented upstream fields are never relayed.
 */
export function pickProjection(target, raw) {
  if (!isRecord(raw)) return null;
  if (raw.kind !== target.kind) return null;
  if (!sameId(raw.topicId, target.topicId)) return null;
  if (!sameId(raw.revisionId, target.revisionId)) return null;
  if (!Number.isSafeInteger(raw.version) || raw.version < 1) return null;
  if (typeof raw.canDecide !== "boolean") return null;
  if (target.kind === "Post") {
    if (typeof raw.text !== "string") return null;
    if (raw.blockedBy !== null && raw.blockedBy !== "evidence") return null;
    const editorial = pickEditorial(raw.editorial);
    if (!editorial) return null;
    const unblocked = raw.blockedBy === null;
    if (raw.canDecide !== (unblocked && editorial.status === "In review")) {
      return null;
    }
    return Object.freeze({
      kind: "Post",
      topicId: target.topicId,
      revisionId: target.revisionId,
      version: raw.version,
      text: raw.text,
      editorial,
      canDecide: raw.canDecide,
      blockedBy: raw.blockedBy,
    });
  }
  if (!sameId(raw.jobId, target.jobId)) return null;
  if (
    typeof raw.scriptStatus !== "string" ||
    !EDITORIAL_STATUSES.has(raw.scriptStatus)
  ) {
    return null;
  }
  if (raw.blockedBy !== null && !CUT_BLOCKERS.has(raw.blockedBy)) return null;
  const decision = raw.decision === null ? null : pickDecision(raw.decision);
  if (raw.decision !== null && !decision) return null;
  const unblocked = raw.blockedBy === null;
  if (raw.canDecide !== (unblocked && decision === null)) return null;
  if (raw.scriptStatus === "Approved") {
    if (raw.blockedBy === "script") return null;
  } else if (
    raw.blockedBy !== "archived" &&
    raw.blockedBy !== "superseded" &&
    raw.blockedBy !== "evidence" &&
    raw.blockedBy !== "script"
  ) {
    // An unapproved script can only be blocked by an earlier V18 blocker.
    return null;
  }
  return Object.freeze({
    kind: "Video",
    topicId: target.topicId,
    revisionId: target.revisionId,
    version: raw.version,
    jobId: target.jobId,
    scriptStatus: raw.scriptStatus,
    decision,
    canDecide: raw.canDecide,
    blockedBy: raw.blockedBy,
  });
}

function drawSecret(randomBytes) {
  const bytes = randomBytes(16);
  if (!bytes || typeof bytes.length !== "number" || bytes.length !== 16) {
    throw new Error("The random source must return sixteen bytes");
  }
  return Buffer.from(bytes).toString("base64url");
}

/** Binds a review listener and resolves once the socket is listening. */
export function listenOn(server, port, host) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      server.removeListener("error", onError);
      server.removeListener("listening", onListening);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onListening = () => {
      cleanup();
      resolve(server.address());
    };
    server.once("error", onError);
    server.once("listening", onListening);
    try {
      server.listen(port, host);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

/**
 * Creates one review listener for one immutable target. Production passes
 * only the target, origin and clock; tests may inject a transport, a clock,
 * a random source and the reader/writer seams.
 */
export function createReviewServer(options = {}) {
  const target = validateTarget(options.target);
  const origin = parseReviewOrigin(options.origin);
  if (!origin) throw new Error("Invalid review origin");
  const clock = options.clock ?? { now: () => Date.now() };
  if (!clock || typeof clock.now !== "function") {
    throw new Error("Invalid review clock");
  }
  const randomBytes = options.randomBytes ?? nodeRandomBytes;
  const readTarget =
    options.readTarget ??
    (options.transport
      ? createReader({ transport: options.transport, timeoutMs: options.timeoutMs })
      : defaultReadTarget);
  const submitDecision =
    options.submitDecision ??
    (options.transport
      ? createSubmitter({
          transport: options.transport,
          timeoutMs: options.timeoutMs,
        })
      : defaultSubmitDecision);
  if (typeof readTarget !== "function" || typeof submitDecision !== "function") {
    throw new Error("Invalid review transport");
  }
  const playback =
    options.playback ??
    createPlayback({ transport: options.transport, timeoutMs: options.timeoutMs });
  if (!playback || typeof playback.openMedia !== "function") {
    throw new Error("Invalid review transport");
  }

  const startedAt = Number.isSafeInteger(options.startedAt)
    ? options.startedAt
    : clock.now();
  const expiresAt = startedAt + SESSION_TTL_MS;
  const expiresAtIso = new Date(expiresAt).toISOString();
  const url = new URL(origin);

  // 128 independent random bits each for the single-use code, the host-only
  // cookie and the public per-launch session ID.
  const code = drawSecret(randomBytes);
  const cookie = drawSecret(randomBytes);
  const launch = drawSecret(randomBytes);

  const state = {
    target,
    assets: loadPhoneAssets(),
    origin,
    expectedHost: url.host.toLowerCase(),
    expectedOrigin: url.origin,
    launch,
    code,
    cookie,
    expiresAt,
    expiresAtIso,
    clock,
    readTarget,
    submitDecision,
    playback,
    paired: false,
    pairLocked: false,
    wrongAttempts: 0,
    writing: false,
    readSeq: 0,
    lockSeq: -1,
    /** Every media response still streaming, so shutdown can stop them. */
    streams: new Set(),
  };

  const sockets = new Set();
  const server = http.createServer((req, res) => {
    handleRequest(req, res, state).catch(() => {
      if (!res.headersSent && !res.destroyed) sendError(res, 503);
      else if (!res.destroyed) res.destroy();
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
  });
  // Even an HTTP parse error answers with the privacy headers and no raw detail.
  server.on("clientError", (_error, socket) => {
    if (!socket || socket.destroyed || !socket.writable) return;
    const body = JSON.stringify({ error: ERROR_MESSAGES[400] });
    const lines = [
      "HTTP/1.1 400 Bad Request",
      "content-type: application/json; charset=utf-8",
      `content-length: ${Buffer.byteLength(body)}`,
      "connection: close",
      ...Object.entries(PRIVACY_HEADERS).map(
        ([name, value]) => `${name}: ${value}`,
      ),
    ];
    try {
      socket.end(`${lines.join("\r\n")}\r\n\r\n${body}`);
    } catch {
      socket.destroy();
    }
  });

  function close() {
    // Stop every live media stream before its socket disappears.
    for (const controller of state.streams) {
      try {
        controller.abort();
      } catch {
        // Ignore a stream that already ended.
      }
    }
    state.streams.clear();
    for (const socket of sockets) socket.destroy();
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
    return new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });
  }

  return { server, state, close };
}

// --- request processing ----------------------------------------------------

function isExpired(state, now = state.clock.now()) {
  // A NaN clock also fails closed.
  return !(now < state.expiresAt);
}

function hostAllowed(req, state) {
  const host = req.headers.host;
  return (
    typeof host === "string" &&
    host.length > 0 &&
    host.toLowerCase() === state.expectedHost
  );
}

function originAllowed(req, state) {
  const origin = req.headers.origin;
  if (origin !== undefined) {
    return typeof origin === "string" && origin === state.expectedOrigin;
  }
  // Every write must carry the exact Origin header; reads may omit it.
  return req.method !== "POST";
}

function fetchMetadataAllowed(req) {
  const site = req.headers["sec-fetch-site"];
  if (site === undefined) return true;
  return typeof site === "string" && (site === "same-origin" || site === "none");
}

const DECISION_PATH = /^\/session\/([A-Za-z0-9_-]+)\/decision$/;
const MEDIA_PATH = /^\/session\/([A-Za-z0-9_-]+)\/(video|captions)$/;

function matchRoute(req) {
  const raw = req.url;
  if (typeof raw !== "string" || !raw.startsWith("/")) return null;
  if (raw.includes("?") || raw.includes("#")) return null;
  if (raw === "/" && req.method === "GET") {
    return { name: "page", private: false };
  }
  if (raw === "/phone.mjs" && req.method === "GET") {
    return { name: "asset", asset: "mjs", private: false };
  }
  if (raw === "/phone.css" && req.method === "GET") {
    return { name: "asset", asset: "css", private: false };
  }
  if (raw === "/pair" && req.method === "POST") {
    return { name: "pair", private: false };
  }
  if (raw === "/session" && req.method === "GET") {
    return { name: "session", private: true };
  }
  const match = DECISION_PATH.exec(raw);
  if (match && req.method === "POST") {
    return { name: "decision", private: true, launch: match[1] };
  }
  const media = MEDIA_PATH.exec(raw);
  if (media && req.method === "GET") {
    return { name: "media", private: true, launch: media[1], kind: media[2] };
  }
  return null;
}

function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function cookieMatches(req, state) {
  const lines = [];
  for (let index = 0; index + 1 < req.rawHeaders.length; index += 2) {
    if (String(req.rawHeaders[index]).toLowerCase() === "cookie") {
      lines.push(String(req.rawHeaders[index + 1]));
    }
  }
  if (lines.length !== 1) return false;
  const values = [];
  for (const part of lines[0].split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== COOKIE_NAME) continue;
    values.push(part.slice(separator + 1).trim());
  }
  if (values.length !== 1) return false;
  return safeEqual(values[0], state.cookie);
}

function writeHead(res, status, extra = {}) {
  res.writeHead(status, { ...PRIVACY_HEADERS, ...extra });
}

function sendError(res, status, extra = {}) {
  if (res.headersSent || res.destroyed) return;
  const message = ERROR_MESSAGES[status] ?? ERROR_MESSAGES[503];
  const body = JSON.stringify({ error: message });
  writeHead(res, status, {
    ...extra,
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendJson(res, status, payload) {
  if (res.headersSent || res.destroyed) return;
  const body = JSON.stringify(payload);
  writeHead(res, status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendAsset(res, asset, body) {
  if (res.headersSent || res.destroyed) return;
  writeHead(res, 200, {
    "content-type": ASSET_TYPES[asset],
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function isJsonContentType(req) {
  const contentType = req.headers["content-type"];
  if (typeof contentType !== "string") return false;
  const mediaType = contentType.split(";")[0].trim().toLowerCase();
  return mediaType === "application/json";
}

function readBody(req, limit) {
  return new Promise((resolve) => {
    const declared = req.headers["content-length"];
    if (typeof declared === "string") {
      const length = Number(declared);
      if (Number.isFinite(length) && length > limit) {
        try {
          req.resume();
        } catch {
          // Ignore a request that is already gone.
        }
        resolve({ tooLarge: true });
        return;
      }
    }
    let done = false;
    let size = 0;
    const chunks = [];
    const finish = (result) => {
      if (done) return;
      done = true;
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
      req.removeListener("aborted", onError);
      resolve(result);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > limit) {
        req.pause();
        try {
          req.resume();
        } catch {
          // Ignore a request that is already gone.
        }
        finish({ tooLarge: true });
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => finish({ buffer: Buffer.concat(chunks) });
    const onError = () => finish({ aborted: true });
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onError);
  });
}

async function readJsonBody(req, res, limit) {
  const result = await readBody(req, limit);
  if (result.aborted) {
    if (!res.destroyed) res.destroy();
    return null;
  }
  if (result.tooLarge) {
    sendError(res, 413);
    return null;
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(result.buffer);
  } catch {
    sendError(res, 400);
    return null;
  }
  try {
    return { value: JSON.parse(text) };
  } catch {
    sendError(res, 400);
    return null;
  }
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

/** Mirrors the US-002 note rules so malformed payloads are 400 before admission. */
function validNote(value, countTrimmed) {
  if (
    typeof value !== "string" ||
    value.includes("\u0000") ||
    !isWellFormedUnicode(value)
  ) {
    return false;
  }
  const trimmed = value.trim();
  const counted = countTrimmed ? trimmed : value;
  const points = Array.from(counted).length;
  return points >= 1 && points <= 500 && trimmed.length > 0;
}

function onlyKeys(value, keys) {
  const own = Object.keys(value);
  return (
    own.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

function isDecisionBody(kind, body) {
  if (!isRecord(body)) return false;
  if (body.status === "Approved") return onlyKeys(body, ["status"]);
  if (body.status !== "Changes requested") return false;
  if (kind === "Post") {
    return onlyKeys(body, ["status", "note"]) && validNote(body.note, false);
  }
  return (
    onlyKeys(body, ["status", "note", "positionMs"]) &&
    validNote(body.note, true) &&
    typeof body.positionMs === "number" &&
    Number.isInteger(body.positionMs) &&
    body.positionMs >= 0 &&
    body.positionMs <= MAX_POSITION_MS
  );
}

function isPairBody(body) {
  if (!isRecord(body)) return false;
  const keys = Object.keys(body);
  return keys.length === 1 && keys[0] === "code" && typeof body.code === "string";
}

function errorStatus(error) {
  if (error instanceof ReviewError) {
    if (
      error.status === 400 ||
      error.status === 404 ||
      error.status === 409
    ) {
      return error.status;
    }
  }
  return 503;
}

function sessionEnvelope(state, target) {
  return Object.freeze({
    launch: state.launch,
    expiresAt: state.expiresAtIso,
    target,
  });
}

// --- handlers --------------------------------------------------------------

async function handleRequest(req, res, state) {
  if (!hostAllowed(req, state)) return sendError(res, 403);
  if (!originAllowed(req, state)) return sendError(res, 403);
  if (!fetchMetadataAllowed(req)) return sendError(res, 403);

  const route = matchRoute(req);
  if (!route) return sendError(res, 404);

  if (isExpired(state)) return sendError(res, 401);
  if (route.private && !cookieMatches(req, state)) return sendError(res, 401);
  if (route.launch !== undefined && route.launch !== state.launch) {
    return sendError(res, 409);
  }

  if (route.name === "page") {
    return sendAsset(res, "html", state.assets.html);
  }
  if (route.name === "asset") {
    return sendAsset(res, route.asset, state.assets[route.asset]);
  }
  if (route.name === "pair") return handlePair(req, res, state);
  if (route.name === "session") return handleSession(req, res, state);
  if (route.name === "media") return handleMedia(req, res, state, route);
  return handleDecision(req, res, state);
}

async function handlePair(req, res, state) {
  if (!isJsonContentType(req)) return sendError(res, 415);
  const parsed = await readJsonBody(req, res, MAX_BODY_BYTES);
  if (!parsed) return;
  if (!isPairBody(parsed.value)) return sendError(res, 400);
  // Recheck the launch deadline before advertising the cookie.
  if (isExpired(state)) return sendError(res, 401);
  if (state.pairLocked || state.paired) return sendError(res, 401);
  if (!safeEqual(parsed.value.code, state.code)) {
    state.wrongAttempts += 1;
    if (state.wrongAttempts >= MAX_PAIR_ATTEMPTS) state.pairLocked = true;
    return sendError(res, 401);
  }
  state.paired = true;
  const maxAge = Math.max(
    0,
    Math.floor((state.expiresAt - state.clock.now()) / 1000),
  );
  const cookie = `${COOKIE_NAME}=${state.cookie}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
  writeHead(res, 204, { "set-cookie": cookie });
  res.end();
}

async function handleSession(req, res, state) {
  if (isExpired(state)) return sendError(res, 401);
  const epoch = (state.readSeq += 1);
  let raw;
  try {
    raw = await state.readTarget(state.target);
  } catch (error) {
    return sendError(res, errorStatus(error));
  }
  if (isExpired(state)) return sendError(res, 401);
  const projection = pickProjection(state.target, raw);
  if (!projection) return sendError(res, 503);
  // Only a successful read begun after the lock was recorded may unlock writes.
  if (state.lockSeq >= 0 && epoch > state.lockSeq) state.lockSeq = -1;
  sendJson(res, 200, sessionEnvelope(state, projection));
}

async function handleDecision(req, res, state) {
  if (!isJsonContentType(req)) return sendError(res, 415);
  const parsed = await readJsonBody(req, res, MAX_BODY_BYTES);
  if (!parsed) return;
  if (!isDecisionBody(state.target.kind, parsed.value)) {
    return sendError(res, 400);
  }
  // Recheck expiry after the body read, before admission and dispatch.
  if (isExpired(state)) return sendError(res, 401);
  if (state.writing || state.lockSeq >= 0) return sendError(res, 409);
  state.writing = true;
  let outcome;
  try {
    // Recheck the deadline immediately before the upstream write.
    if (isExpired(state)) {
      state.writing = false;
      return sendError(res, 401);
    }
    outcome = await state.submitDecision(state.target, parsed.value);
  } catch (error) {
    state.writing = false;
    const status = errorStatus(error);
    if (status === 409 || status === 503) state.lockSeq = state.readSeq;
    return sendError(res, status);
  }
  state.writing = false;
  const projection = pickProjection(state.target, outcome);
  if (!projection) {
    // A malformed acknowledgement leaves the write outcome uncertain.
    state.lockSeq = state.readSeq;
    return sendError(res, 503);
  }
  sendJson(res, 200, sessionEnvelope(state, projection));
}

/**
 * Serves the one pinned artifact of this launch. The response is written only
 * after the upstream answer has been checked, and the body is streamed chunk
 * by chunk so a disconnect or shutdown stops the upstream read at once.
 */
async function handleMedia(req, res, state, route) {
  // A Post launch pins no cut, so it has no media to serve at all.
  if (state.target.kind !== "Video") return sendError(res, 404);
  if (isExpired(state)) return sendError(res, 401);

  const controller = new AbortController();
  state.streams.add(controller);
  let media = null;
  let finished = false;
  const cancelUpstream = (current = media) => {
    if (!controller.signal.aborted) controller.abort();
    if (current) {
      try {
        current.cancel();
      } catch {
        // Ignore a stream that already ended.
      }
    }
  };
  // Installed before the upstream call so a phone that disconnects while the
  // upstream headers are still pending cancels that read as well.
  const onClose = () => {
    if (finished) return;
    finished = true;
    cancelUpstream();
  };
  res.on("close", onClose);

  try {
    try {
      media = await state.playback.openMedia(
        state.target,
        route.kind,
        req.headers.range,
        { signal: controller.signal },
      );
    } catch (error) {
      if (controller.signal.aborted || res.destroyed) return;
      return sendError(res, errorStatus(error));
    }

    if (controller.signal.aborted || res.destroyed) {
      cancelUpstream(media);
      return;
    }
    // Recheck the fixed deadline before a single byte of private media leaves.
    if (isExpired(state)) {
      cancelUpstream(media);
      return sendError(res, 401);
    }
    if (media.status === 416) {
      cancelUpstream(media);
      // The range cannot be satisfied: keep its own meaning and the upstream
      // length, and answer with the listener's sanitized body, never the API's.
      return sendError(res, 416, media.headers);
    }
    await sendMedia(res, media);
  } finally {
    finished = true;
    res.removeListener("close", onClose);
    state.streams.delete(controller);
  }
}

async function sendMedia(res, media) {
  try {
    writeHead(res, media.status, media.headers);
    while (true) {
      const next = await media.read();
      if (next.done) break;
      if (res.destroyed) break;
      if (!res.write(next.value)) {
        await drained(res);
        if (res.destroyed) break;
      }
    }
    if (!res.destroyed) res.end();
  } catch {
    // A failed read terminates playback: no error text, no second request.
    if (!res.destroyed) res.destroy();
  }
}

/** Resolves when a paused response may take more bytes, or when it is gone. */
function drained(res) {
  if (res.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      res.removeListener("drain", done);
      res.removeListener("close", done);
      res.removeListener("error", done);
      resolve();
    };
    res.on("drain", done);
    res.on("close", done);
    res.on("error", done);
  });
}
