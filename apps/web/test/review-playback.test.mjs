// US-004 — serve pinned playback and captions for the private review listener.
// Every case drives the real listener over an ephemeral loopback port with an
// injected transport that answers like the fixed API, so no tunnel, provider,
// credentials or port 8090 reservation is needed.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
  COOKIE_NAME,
  SESSION_TTL_MS,
  createReviewServer,
  listenOn,
} from "../review/server.mjs";

const TOPIC = "11111111-1111-4111-8111-111111111111";
const REV = "22222222-2222-4222-8222-222222222222";
const JOB = "33333333-3333-4333-8333-333333333333";
const OTHER_TOPIC = "11111111-1111-4111-8111-111111111112";
const OTHER_REV = "22222222-2222-4222-8222-222222222223";
const OTHER_JOB = "33333333-3333-4333-8333-333333333334";
const OTHER_LAUNCH = "AAAAAAAAAAAAAAAAAAAAAA";
const SNAPSHOT = "44444444-4444-4444-8444-444444444444";

const ORIGIN = "https://review.example.test/";
const HOST = "review.example.test";
const ORIGIN_HEADER = "https://review.example.test";
const T0 = Date.parse("2026-12-25T10:00:00Z");
const API = "http://127.0.0.1:8080";

/** A 64-byte fixture MP4 stand-in whose every byte is identifiable. */
const VIDEO_BYTES = Buffer.from("0123456789abcdef".repeat(4), "utf8");
const CAPTION_BYTES = Buffer.from(
  "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nSaved cut cue.\n",
  "utf8",
);

const cutTarget = (ids = {}) => ({
  kind: "Video",
  topicId: ids.topicId ?? TOPIC,
  revisionId: ids.revisionId ?? REV,
  jobId: ids.jobId ?? JOB,
});

const postTarget = (ids = {}) => ({
  kind: "Post",
  topicId: ids.topicId ?? TOPIC,
  revisionId: ids.revisionId ?? REV,
});

const mediaUrl = (ids = {}, kind = "video") =>
  `${API}/topics/${ids.topicId ?? TOPIC}/outputs/Video/revisions/${
    ids.revisionId ?? REV
  }/previews/${ids.jobId ?? JOB}/${kind}`;

// --- API fixtures ----------------------------------------------------------

/** Mirrors the API's own single-range planner so responses match the real one. */
function planRange(header, length) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return { kind: "full" };
  const [, first, last] = match;
  if (first === "" && last === "") return { kind: "full" };
  if (first === "") {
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
  if (!Number.isSafeInteger(end)) return { kind: "partial", start, end: length - 1 };
  if (end < start) return { kind: "full" };
  return { kind: "partial", start, end: Math.min(end, length - 1) };
}

function streamOf(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
      controller.close();
    },
  });
}

function answer(status, headers, chunks) {
  return { status, headers: new Headers(headers), body: streamOf(chunks) };
}

function jsonAnswer(status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  return answer(status, { "content-type": "application/json; charset=utf-8" }, [body]);
}

function videoAnswer(range, bytes = VIDEO_BYTES) {
  const base = { "content-type": "video/mp4", "accept-ranges": "bytes" };
  if (range === undefined) {
    return answer(
      200,
      { ...base, "content-length": String(bytes.length), "cache-control": "no-store" },
      [bytes],
    );
  }
  const plan = planRange(range, bytes.length);
  if (plan.kind === "unsatisfiable") {
    return jsonAnswer(416, { ret: -416, error: "Range Not Satisfiable" });
  }
  if (plan.kind === "full") {
    return answer(
      200,
      { ...base, "content-length": String(bytes.length), "cache-control": "no-store" },
      [bytes],
    );
  }
  const slice = bytes.subarray(plan.start, plan.end + 1);
  return answer(
    206,
    {
      ...base,
      "content-length": String(slice.length),
      "content-range": `bytes ${plan.start}-${plan.end}/${bytes.length}`,
      "cache-control": "no-store",
    },
    [slice],
  );
}

/** The API's 416 carries its own content-range and a JSON error body. */
function unsatisfiableAnswer(bytes = VIDEO_BYTES) {
  const body = Buffer.from(
    JSON.stringify({ ret: -416, error: "Range Not Satisfiable" }),
    "utf8",
  );
  return answer(
    416,
    {
      "content-type": "application/json; charset=utf-8",
      "accept-ranges": "bytes",
      "content-range": `bytes */${bytes.length}`,
      "content-length": String(body.length),
      "cache-control": "no-store",
    },
    [body],
  );
}

const postRevisionView = (ids = {}) => ({
  topicId: ids.topicId ?? TOPIC,
  kind: "Post",
  history: [
    {
      revision: {
        id: ids.revisionId ?? REV,
        topicId: ids.topicId ?? TOPIC,
        kind: "Post",
        snapshotId: SNAPSHOT,
        version: 2,
        text: "Saved review text.",
      },
      briefVersion: 1,
      needsReview: false,
      editorial: { status: "In review" },
    },
  ],
  choices: [{ snapshotId: SNAPSHOT, briefVersion: 1 }],
});

const videoRevisionView = (ids = {}) => ({
  topicId: ids.topicId ?? TOPIC,
  kind: "Video",
  history: [
    {
      revision: {
        id: ids.revisionId ?? REV,
        topicId: ids.topicId ?? TOPIC,
        kind: "Video",
        snapshotId: SNAPSHOT,
        version: 3,
        text: "Saved video script.",
      },
      briefVersion: 1,
      needsReview: false,
      editorial: { status: "Approved" },
    },
  ],
  choices: [{ snapshotId: SNAPSHOT, briefVersion: 1 }],
});

const cutReview = (ids = {}) => ({
  topicId: ids.topicId ?? TOPIC,
  revisionId: ids.revisionId ?? REV,
  jobId: ids.jobId ?? JOB,
  decision: null,
  canDecide: true,
  canExport: false,
  blockedBy: null,
});

/**
 * The synthetic fixed API: it answers like the real one and records every
 * call so a test can prove which upstream URLs and headers were used.
 */
function createApi(options = {}) {
  const ids = {
    topicId: options.topicId ?? TOPIC,
    revisionId: options.revisionId ?? REV,
    jobId: options.jobId ?? JOB,
  };
  const calls = [];
  const mediaCalls = [];
  const transport = async (url, init = {}) => {
    const record = { url, init };
    calls.push(record);
    const path = new URL(url).pathname;
    const media = /\/outputs\/Video\/revisions\/([^/]+)\/previews\/([^/]+)\/(video|captions)$/.exec(
      path,
    );
    if (media) {
      mediaCalls.push(record);
      const kind = media[3];
      if (options.media) {
        const answerOverride = await options.media(kind, init, record);
        if (answerOverride) return answerOverride;
      }
      if (kind === "captions") {
        return answer(
          200,
          {
            "content-type": "text/vtt; charset=utf-8",
            "content-length": String(CAPTION_BYTES.length),
            "cache-control": "no-store",
          },
          [CAPTION_BYTES],
        );
      }
      const range = init.headers?.range ?? init.headers?.Range;
      const planned = planRange(range ?? "", VIDEO_BYTES.length);
      if (range !== undefined && planned.kind === "unsatisfiable") {
        return unsatisfiableAnswer(VIDEO_BYTES);
      }
      return videoAnswer(range);
    }
    if (path.endsWith("/outputs/Video/revisions")) {
      return jsonAnswer(200, { ret: 0, data: videoRevisionView(ids) });
    }
    if (
      /\/outputs\/Video\/revisions\/[^/]+\/previews\/[^/]+\/review$/.test(path)
    ) {
      return jsonAnswer(200, { ret: 0, data: cutReview(ids) });
    }
    if (path.endsWith("/outputs/Post/revisions")) {
      return jsonAnswer(200, { ret: 0, data: postRevisionView(ids) });
    }
    return jsonAnswer(404, { ret: -404, error: "Not found" });
  };
  return { transport, calls, mediaCalls };
}

// --- HTTP harness ----------------------------------------------------------

function request(port, { method = "GET", path = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(body, "utf8");
    const allHeaders = { host: HOST, ...headers };
    if (payload && allHeaders["content-length"] === undefined) {
      allHeaders["content-length"] = String(payload.length);
    }
    let responded = false;
    const req = http.request(
      { host: "127.0.0.1", port, method, path, headers: allHeaders, agent: false },
      (res) => {
        responded = true;
        const chunks = [];
        let settled = false;
        const finish = (aborted, error) => {
          if (settled) return;
          settled = true;
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
            aborted,
            error,
          });
        };
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => finish(false));
        res.on("aborted", () => finish(true));
        res.on("error", (error) => finish(true, error));
        res.on("close", () => finish(res.complete === false));
      },
    );
    req.on("error", (error) => {
      if (!responded) reject(error);
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function assertPrivacyHeaders(headers) {
  assert.equal(headers["cache-control"], "no-store");
  assert.equal(headers["cross-origin-resource-policy"], "same-origin");
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["referrer-policy"], "no-referrer");
  const csp = headers["content-security-policy"];
  assert.equal(typeof csp, "string");
  assert.ok(csp.includes("default-src 'self'"), csp);
  assert.ok(csp.includes("frame-ancestors 'none'"), csp);
  assert.ok(csp.includes("base-uri 'none'"), csp);
  assert.ok(csp.includes("object-src 'none'"), csp);
  assert.equal(headers["access-control-allow-origin"], undefined);
}

/** The sanitized error body the listener answers with, and nothing else. */
function assertSanitized(response, status, message) {
  assert.equal(response.status, status, `expected a ${status}`);
  assertPrivacyHeaders(response.headers);
  const parsed = JSON.parse(response.body.toString("utf8"));
  assert.deepEqual(Object.keys(parsed), ["error"]);
  assert.equal(parsed.error, message);
  assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
}

const sanitized = {
  400: "The review request was invalid.",
  401: "The review session is not authorized.",
  403: "The review request is not allowed from this origin.",
  404: "Not found.",
  409: "The review state does not allow this request.",
  416: "The requested range is not satisfiable.",
  503: "The review service is unavailable.",
};

function fakeClock(start = T0) {
  let current = start;
  return {
    now: () => current,
    set(value) {
      current = value;
    },
    advance(ms) {
      current += ms;
    },
  };
}

async function waitFor(predicate, timeoutMs = 3000, label = "condition") {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** One paired listener for the pinned target, with its synthetic API. */
async function startPaired({
  target = cutTarget(),
  api = createApi(),
  clock = fakeClock(),
  timeoutMs,
} = {}) {
  const instance = createReviewServer({
    target,
    origin: ORIGIN,
    clock,
    transport: api.transport,
    timeoutMs,
  });
  await listenOn(instance.server, 0, "127.0.0.1");
  const port = instance.server.address().port;
  const pairing = await request(port, {
    method: "POST",
    path: "/pair",
    headers: {
      host: HOST,
      origin: ORIGIN_HEADER,
      "content-type": "application/json",
    },
    body: JSON.stringify({ code: instance.state.code }),
  });
  assert.equal(pairing.status, 204, "expected the fixture to pair");
  const setCookies = pairing.headers["set-cookie"];
  assert.ok(Array.isArray(setCookies), "expected a Set-Cookie header");
  const cookie = setCookies[0].split(";")[0];
  assert.ok(cookie.startsWith(`${COOKIE_NAME}=`));
  return {
    ...instance,
    port,
    clock,
    api,
    cookie,
    launch: instance.state.launch,
    close: instance.close,
  };
}

/**
 * A client that exposes the bytes it already received before aborting. A
 * request the listener terminates before any response resolves with
 * `status: null`, so a test fails on the assertion instead of hanging.
 */
function streamClient(port, path, headers) {
  return new Promise((resolve) => {
    const req = http.request(
      { host: "127.0.0.1", port, path, method: "GET", headers: { host: HOST, ...headers }, agent: false },
      (res) => {
        const client = {
          req,
          res,
          status: res.statusCode,
          headers: res.headers,
          chunks: [],
          ended: false,
          aborted: false,
          received: () => Buffer.concat(client.chunks),
        };
        res.on("data", (chunk) => client.chunks.push(chunk));
        res.on("end", () => {
          client.ended = true;
        });
        res.on("aborted", () => {
          client.aborted = true;
        });
        res.on("error", () => {
          client.aborted = true;
        });
        resolve(client);
      },
    );
    req.on("error", (error) => {
      resolve({
        req,
        res: null,
        status: null,
        headers: {},
        chunks: [],
        ended: false,
        aborted: true,
        error,
        received: () => Buffer.alloc(0),
      });
    });
    req.end();
  });
}

/** An upstream body that sends one chunk and then never finishes on its own. */
function stalledBody(chunks = [VIDEO_BYTES.subarray(0, 16)]) {
  const state = { cancelled: false };
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

/**
 * An upstream body that sends its chunks and fails only when the test says so,
 * so a midstream failure is never mistaken for one that beat the response head.
 */
function controllableBody(chunks = [VIDEO_BYTES.subarray(0, 16)]) {
  const state = { cancelled: false, failed: false, controller: null };
  const stream = new ReadableStream({
    start(controller) {
      state.controller = controller;
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return {
    stream,
    state,
    fail(error = new Error("upstream socket closed")) {
      if (state.failed) return;
      state.failed = true;
      state.controller.error(error);
    },
  };
}

const videoOf = (answerBody, headers = {}) => ({
  status: 200,
  headers: new Headers({
    "content-type": "video/mp4",
    "accept-ranges": "bytes",
    "content-length": String(VIDEO_BYTES.length),
    ...headers,
  }),
  body: answerBody,
});

// --- AC-1 ------------------------------------------------------------------

test("AC-1: a paired GET video reaches the pinned cut and returns the complete MP4 with 200", async () => {
  const api = createApi();
  const ctx = await startPaired({ api });
  try {
    const response = await request(ctx.port, {
      path: `/session/${ctx.launch}/video`,
      headers: { cookie: ctx.cookie },
    });
    assert.equal(response.status, 200);
    assert.equal(response.aborted, false);
    assert.equal(response.headers["content-type"], "video/mp4");
    assert.equal(response.headers["accept-ranges"], "bytes");
    assert.equal(response.headers["content-length"], String(VIDEO_BYTES.length));
    assert.equal(response.headers["content-range"], undefined);
    assert.deepEqual(response.body, VIDEO_BYTES);
    assertPrivacyHeaders(response.headers);

    assert.equal(api.mediaCalls.length, 1);
    assert.equal(api.mediaCalls[0].url, mediaUrl({}, "video"));
    assert.equal(api.mediaCalls[0].init.method, "GET");
    assert.equal(api.mediaCalls[0].init.headers?.range, undefined);
  } finally {
    await ctx.close();
  }
});

test("AC-1: the media read addresses exactly the pinned cut identity", async () => {
  const ids = { topicId: OTHER_TOPIC, revisionId: OTHER_REV, jobId: OTHER_JOB };
  const api = createApi(ids);
  const ctx = await startPaired({ target: cutTarget(ids), api });
  try {
    const response = await request(ctx.port, {
      path: `/session/${ctx.launch}/video`,
      headers: { cookie: ctx.cookie },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, VIDEO_BYTES);
    assert.equal(api.mediaCalls.length, 1);
    assert.equal(api.mediaCalls[0].url, mediaUrl(ids, "video"));
    assert.equal(api.mediaCalls[0].url.includes(JOB), false);
  } finally {
    await ctx.close();
  }
});

// --- AC-2 ------------------------------------------------------------------

test("AC-2: the captions route returns only the matching 200 text/vtt bytes with UTF-8 metadata", async () => {
  const api = createApi();
  const ctx = await startPaired({ api });
  try {
    const response = await request(ctx.port, {
      path: `/session/${ctx.launch}/captions`,
      headers: { cookie: ctx.cookie },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers["content-type"], "text/vtt; charset=utf-8");
    assert.equal(response.headers["accept-ranges"], undefined);
    assert.equal(response.headers["content-length"], String(CAPTION_BYTES.length));
    assert.deepEqual(response.body, CAPTION_BYTES);
    assert.equal(response.body.toString("utf8").startsWith("WEBVTT"), true);
    assertPrivacyHeaders(response.headers);

    assert.equal(api.mediaCalls.length, 1);
    assert.equal(api.mediaCalls[0].url, mediaUrl({}, "captions"));
    assert.equal(api.mediaCalls[0].init.headers?.range, undefined);
  } finally {
    await ctx.close();
  }
});

// --- AC-3 ------------------------------------------------------------------

const rangeCases = [
  ["bounded", "bytes=0-15", 0, 15],
  ["open", "bytes=32-", 32, 63],
  ["suffix", "bytes=-16", 48, 63],
];

for (const [label, range, start, end] of rangeCases) {
  test(`AC-3: a single ${label} Range reaches the exact video endpoint and returns matching 206 metadata`, async () => {
    const api = createApi();
    const ctx = await startPaired({ api });
    try {
      const response = await request(ctx.port, {
        path: `/session/${ctx.launch}/video`,
        headers: { cookie: ctx.cookie, range },
      });
      const expected = VIDEO_BYTES.subarray(start, end + 1);
      assert.equal(response.status, 206);
      assert.equal(response.headers["content-type"], "video/mp4");
      assert.equal(response.headers["accept-ranges"], "bytes");
      assert.equal(response.headers["content-length"], String(expected.length));
      assert.equal(
        response.headers["content-range"],
        `bytes ${start}-${end}/${VIDEO_BYTES.length}`,
      );
      assert.deepEqual(response.body, expected);
      assertPrivacyHeaders(response.headers);

      assert.equal(api.mediaCalls.length, 1);
      assert.equal(api.mediaCalls[0].url, mediaUrl({}, "video"));
      assert.equal(api.mediaCalls[0].init.headers.range, range);
    } finally {
      await ctx.close();
    }
  });
}

// --- AC-4 ------------------------------------------------------------------

const unsatisfiableRanges = [
  ["past the end", "bytes=64-96"],
  ["a zero suffix", "bytes=-0"],
  ["a start beyond any byte", "bytes=99999999999999999999-"],
];

for (const [label, range] of unsatisfiableRanges) {
  test(`AC-4: an unsatisfiable range (${label}) preserves 416 and bytes */length without the API error body`, async () => {
    const api = createApi();
    const ctx = await startPaired({ api });
    try {
      const response = await request(ctx.port, {
        path: `/session/${ctx.launch}/video`,
        headers: { cookie: ctx.cookie, range },
      });
      assertSanitized(response, 416, sanitized[416]);
      assert.equal(response.headers["content-range"], `bytes */${VIDEO_BYTES.length}`);
      assert.equal(response.headers["accept-ranges"], "bytes");
      const text = response.body.toString("utf8");
      assert.equal(text.includes("Range Not Satisfiable"), false);
      assert.equal(text.includes("-416"), false);
      assert.equal(api.mediaCalls.length, 1);
      assert.equal(api.mediaCalls[0].init.headers.range, range);
    } finally {
      await ctx.close();
    }
  });
}

// --- AC-5 ------------------------------------------------------------------

const droppedRanges = [
  ["a multiple range", "bytes=0-15,32-47"],
  ["a non-numeric range", "bytes=abc-def"],
  ["an empty range", "bytes=-"],
  ["another unit", "items=0-15"],
  ["a reversed range", "bytes=32-0"],
  ["junk", "15-20"],
];

for (const [label, range] of droppedRanges) {
  test(`AC-5: ${label} is omitted upstream and yields the whole video`, async () => {
    const api = createApi();
    const ctx = await startPaired({ api });
    try {
      const response = await request(ctx.port, {
        path: `/session/${ctx.launch}/video`,
        headers: { cookie: ctx.cookie, range },
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers["content-type"], "video/mp4");
      assert.equal(response.headers["content-range"], undefined);
      assert.deepEqual(response.body, VIDEO_BYTES);
      assertPrivacyHeaders(response.headers);

      assert.equal(api.mediaCalls.length, 1);
      assert.equal(api.mediaCalls[0].init.headers?.range, undefined);
      assert.deepEqual(Object.keys(api.mediaCalls[0].init.headers ?? {}), []);
    } finally {
      await ctx.close();
    }
  });
}

test("AC-5: a caption Range header is omitted upstream and yields the whole captions", async () => {
  const api = createApi();
  const ctx = await startPaired({ api });
  try {
    const response = await request(ctx.port, {
      path: `/session/${ctx.launch}/captions`,
      headers: { cookie: ctx.cookie, range: "bytes=0-15" },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers["content-type"], "text/vtt; charset=utf-8");
    assert.deepEqual(response.body, CAPTION_BYTES);
    assert.equal(api.mediaCalls.length, 1);
    assert.deepEqual(api.mediaCalls[0].init.headers ?? {}, {});
  } finally {
    await ctx.close();
  }
});

// --- AC-6 ------------------------------------------------------------------

test("AC-6: a Post session, a wrong launch and an unpaired browser never fetch media", async () => {
  const postApi = createApi();
  const post = await startPaired({ target: postTarget(), api: postApi });
  try {
    const denied = await request(post.port, {
      path: `/session/${post.launch}/video`,
      headers: { cookie: post.cookie },
    });
    assertSanitized(denied, 404, sanitized[404]);
    assert.equal(postApi.mediaCalls.length, 0);
    assert.equal(postApi.calls.length, 0);
  } finally {
    await post.close();
  }

  const api = createApi();
  const ctx = await startPaired({ api });
  try {
    const wrongLaunch = await request(ctx.port, {
      path: `/session/${OTHER_LAUNCH}/video`,
      headers: { cookie: ctx.cookie },
    });
    assertSanitized(wrongLaunch, 409, sanitized[409]);
    const wrongCaptionLaunch = await request(ctx.port, {
      path: `/session/${OTHER_LAUNCH}/captions`,
      headers: { cookie: ctx.cookie },
    });
    assertSanitized(wrongCaptionLaunch, 409, sanitized[409]);

    const missingCookie = await request(ctx.port, {
      path: `/session/${ctx.launch}/video`,
      headers: {},
    });
    assertSanitized(missingCookie, 401, sanitized[401]);

    const wrongCookie = await request(ctx.port, {
      path: `/session/${ctx.launch}/captions`,
      headers: { cookie: `${COOKIE_NAME}=not-the-secret` },
    });
    assertSanitized(wrongCookie, 401, sanitized[401]);
    assert.equal(api.mediaCalls.length, 0);

    // Control: the one authorized request does reach the pinned media.
    const allowed = await request(ctx.port, {
      path: `/session/${ctx.launch}/video`,
      headers: { cookie: ctx.cookie },
    });
    assert.equal(allowed.status, 200);
    assert.equal(api.mediaCalls.length, 1);
  } finally {
    await ctx.close();
  }
});

// --- AC-7 ------------------------------------------------------------------

test("AC-7: an invalid Host, a foreign Origin and cross-site metadata cannot reach playback", async () => {
  const api = createApi();
  const ctx = await startPaired({ api });
  const path = `/session/${ctx.launch}/video`;
  try {
    const cases = [
      ["foreign host", { host: "evil.example.test", cookie: ctx.cookie }],
      ["host with a port", { host: `${HOST}:8443`, cookie: ctx.cookie }],
      ["foreign origin", { cookie: ctx.cookie, origin: "https://evil.example.test" }],
      ["cross-site fetch metadata", { cookie: ctx.cookie, "sec-fetch-site": "cross-site" }],
      ["same-site fetch metadata", { cookie: ctx.cookie, "sec-fetch-site": "same-site" }],
      ["cross-origin fetch metadata", { cookie: ctx.cookie, "sec-fetch-site": "same-origin", origin: "https://other.example.test" }],
    ];
    for (const [label, headers] of cases) {
      const response = await request(ctx.port, {
        path,
        headers: { host: HOST, ...headers },
      });
      assertSanitized(response, 403, sanitized[403]);
      assert.equal(api.mediaCalls.length, 0, label);
    }

    // Forwarded routing headers cannot buy a way in either.
    const forwarded = await request(ctx.port, {
      path,
      headers: {
        host: HOST,
        "x-forwarded-host": HOST,
        "x-forwarded-for": "127.0.0.1",
        "x-forwarded-proto": "https",
        cookie: `${COOKIE_NAME}=wrong`,
      },
    });
    assertSanitized(forwarded, 401, sanitized[401]);
    assert.equal(api.mediaCalls.length, 0);

    const allowed = await request(ctx.port, { path, headers: { cookie: ctx.cookie } });
    assert.equal(allowed.status, 200);
    assert.equal(api.mediaCalls.length, 1);
  } finally {
    await ctx.close();
  }
});

test("AC-7: alternate media paths and unknown verbs cannot reach playback", async () => {
  const api = createApi();
  const ctx = await startPaired({ api });
  const launch = ctx.launch;
  try {
    const cases = [
      ["trailing slash", "GET", `/session/${launch}/video/`],
      ["extra segment", "GET", `/session/${launch}/video/extra`],
      ["plural", "GET", `/session/${launch}/videos`],
      ["uppercase", "GET", `/session/${launch}/Video`],
      ["query", "GET", `/session/${launch}/video?range=bytes=0-1`],
      ["encoded", "GET", `/session/${launch}/%76ideo`],
      ["double slash", "GET", `//session/${launch}/video`],
      ["captions suffix", "GET", `/session/${launch}/captions.vtt`],
      ["prefix", "GET", `/session/${launch}/previews/video`],
      ["post verb", "POST", `/session/${launch}/video`],
      ["delete verb", "DELETE", `/session/${launch}/video`],
      ["head verb", "HEAD", `/session/${launch}/captions`],
      ["api path", "GET", `/topics/${TOPIC}/outputs/Video/revisions/${REV}/previews/${JOB}/video`],
    ];
    for (const [label, method, path] of cases) {
      const response = await request(ctx.port, {
        method,
        path,
        headers: { cookie: ctx.cookie, origin: ORIGIN_HEADER },
      });
      assert.equal(response.status, 404, label);
      assertPrivacyHeaders(response.headers);
      assert.equal(api.mediaCalls.length, 0, label);
    }

    const allowed = await request(ctx.port, {
      path: `/session/${launch}/video`,
      headers: { cookie: ctx.cookie },
    });
    assert.equal(allowed.status, 200);
    assert.equal(api.mediaCalls.length, 1);
  } finally {
    await ctx.close();
  }
});

test("AC-7: an expired session cannot reach playback", async () => {
  const api = createApi();
  const clock = fakeClock();
  const ctx = await startPaired({ api, clock });
  try {
    clock.advance(SESSION_TTL_MS);
    const video = await request(ctx.port, {
      path: `/session/${ctx.launch}/video`,
      headers: { cookie: ctx.cookie, range: "bytes=0-15" },
    });
    assertSanitized(video, 401, sanitized[401]);
    const captions = await request(ctx.port, {
      path: `/session/${ctx.launch}/captions`,
      headers: { cookie: ctx.cookie },
    });
    assertSanitized(captions, 401, sanitized[401]);
    assert.equal(api.mediaCalls.length, 0);
  } finally {
    await ctx.close();
  }
});

// --- AC-8 ------------------------------------------------------------------

test("AC-8: a playback request forwards no cookie, authorization, forwarding or extra client headers", async () => {
  const api = createApi();
  const ctx = await startPaired({ api });
  try {
    const response = await request(ctx.port, {
      path: `/session/${ctx.launch}/video`,
      headers: {
        cookie: ctx.cookie,
        authorization: "Bearer browser-secret",
        "x-forwarded-for": "203.0.113.7",
        "x-forwarded-host": "elsewhere.example.test",
        "x-forwarded-proto": "https",
        "x-real-ip": "203.0.113.7",
        referer: "https://review.example.test/session",
        "user-agent": "phone-browser/1.0",
        accept: "*/*",
        "accept-encoding": "gzip",
        pragma: "no-cache",
        range: "bytes=0-15",
      },
    });
    assert.equal(response.status, 206);
    assert.equal(api.mediaCalls.length, 1);
    const { url, init } = api.mediaCalls[0];
    assert.equal(url, mediaUrl({}, "video"));
    assert.equal(new URL(url).origin, API);
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "manual");
    assert.equal(init.body, undefined);
    assert.deepEqual(Object.keys(init.headers ?? {}), ["range"]);
    assert.equal(init.headers.range, "bytes=0-15");
    const serialized = JSON.stringify(init.headers);
    assert.equal(serialized.includes("browser-secret"), false);
    assert.equal(serialized.includes(ctx.state.cookie), false);
    assert.equal(serialized.includes("203.0.113.7"), false);
    assert.equal(serialized.includes("phone-browser"), false);
    assert.equal(serialized.includes("elsewhere.example.test"), false);
  } finally {
    await ctx.close();
  }
});

// --- AC-9 ------------------------------------------------------------------

const contradictory = [
  [
    "a redirect",
    () => answer(302, { location: "http://127.0.0.1:9999/elsewhere" }, []),
    {},
  ],
  [
    "an unexpected video type",
    () => answer(200, { "content-type": "text/html", "content-length": "5" }, [Buffer.from("<html>")]),
    {},
  ],
  [
    "a JSON video answer",
    () => jsonAnswer(200, { ret: 0, data: "not bytes" }),
    {},
  ],
  [
    "an upstream 500",
    () => jsonAnswer(500, { ret: -500, error: "Storage failed" }),
    {},
  ],
  [
    "a range that does not match the request",
    () =>
      answer(
        206,
        {
          "content-type": "video/mp4",
          "accept-ranges": "bytes",
          "content-length": "4",
          "content-range": "bytes 0-3/64",
        },
        [VIDEO_BYTES.subarray(0, 4)],
      ),
    { range: "bytes=0-15" },
  ],
  [
    "a content-length that contradicts the range",
    () =>
      answer(
        206,
        {
          "content-type": "video/mp4",
          "accept-ranges": "bytes",
          "content-length": "5",
          "content-range": "bytes 0-15/64",
        },
        [VIDEO_BYTES.subarray(0, 16)],
      ),
    { range: "bytes=0-15" },
  ],
  [
    "a partial answer with no content-range",
    () =>
      answer(
        206,
        { "content-type": "video/mp4", "accept-ranges": "bytes", "content-length": "16" },
        [VIDEO_BYTES.subarray(0, 16)],
      ),
    { range: "bytes=0-15" },
  ],
  [
    "a partial answer to an unrequested range",
    () =>
      answer(
        206,
        {
          "content-type": "video/mp4",
          "accept-ranges": "bytes",
          "content-length": "16",
          "content-range": "bytes 0-15/64",
        },
        [VIDEO_BYTES.subarray(0, 16)],
      ),
    {},
  ],
  [
    "a 416 without a content-range",
    () => jsonAnswer(416, { ret: -416, error: "Range Not Satisfiable" }),
    { range: "bytes=64-96" },
  ],
  [
    "a 416 for a range that was never forwarded",
    () => unsatisfiableAnswer(VIDEO_BYTES),
    {},
  ],
  [
    "a video without accept-ranges",
    () =>
      answer(
        200,
        { "content-type": "video/mp4", "content-length": String(VIDEO_BYTES.length) },
        [VIDEO_BYTES],
      ),
    {},
  ],
  [
    "a video without a readable body",
    () => ({ status: 200, headers: new Headers({ "content-type": "video/mp4", "accept-ranges": "bytes", "content-length": "64" }), body: null }),
    {},
  ],
];

for (const [label, media, headers, _unused] of contradictory) {
  test(`AC-9: ${label} fails before any response byte with a sanitized 503`, async () => {
    const api = createApi({ media: () => media() });
    const ctx = await startPaired({ api });
    try {
      const response = await request(ctx.port, {
        path: `/session/${ctx.launch}/video`,
        headers: { cookie: ctx.cookie, ...headers },
      });
      assertSanitized(response, 503, sanitized[503]);
      const text = response.body.toString("utf8");
      assert.equal(text.includes("Range Not Satisfiable"), false);
      assert.equal(text.includes("Storage failed"), false);
      assert.equal(text.includes("9999"), false);
      assert.equal(text.includes("bytes "), false);
      assert.equal(text.includes("<html>"), false);
      assert.equal(api.mediaCalls.length, 1);
    } finally {
      await ctx.close();
    }
  });
}

test("AC-9: an upstream media answer that never arrives fails with a sanitized 503 at the deadline", async () => {
  const api = createApi({ media: () => new Promise(() => {}) });
  const ctx = await startPaired({ api, timeoutMs: 25 });
  try {
    const response = await request(ctx.port, {
      path: `/session/${ctx.launch}/video`,
      headers: { cookie: ctx.cookie },
    });
    assertSanitized(response, 503, sanitized[503]);
    assert.equal(api.mediaCalls.length, 1);
    assert.equal(api.mediaCalls[0].init.signal instanceof AbortSignal, true);
  } finally {
    await ctx.close();
  }
});

test("AC-9: a captions answer with an unexpected type fails with a sanitized 503", async () => {
  const api = createApi({
    media: () =>
      answer(
        200,
        { "content-type": "text/html; charset=utf-8", "content-length": "4" },
        [Buffer.from("nope")],
      ),
  });
  const ctx = await startPaired({ api });
  try {
    const response = await request(ctx.port, {
      path: `/session/${ctx.launch}/captions`,
      headers: { cookie: ctx.cookie },
    });
    assertSanitized(response, 503, sanitized[503]);
    assert.equal(response.body.toString("utf8").includes("nope"), false);
    assert.equal(api.mediaCalls.length, 1);
  } finally {
    await ctx.close();
  }
});

// --- AC-10 -----------------------------------------------------------------

test("AC-10: a missing artifact returns a sanitized 404 and no alternative cut is fetched", async () => {
  const api = createApi({
    media: () =>
      jsonAnswer(404, { ret: -404, error: "Preview media not found" }),
  });
  const ctx = await startPaired({ api });
  try {
    const response = await request(ctx.port, {
      path: `/session/${ctx.launch}/video`,
      headers: { cookie: ctx.cookie },
    });
    assertSanitized(response, 404, sanitized[404]);
    assert.equal(response.body.toString("utf8").includes("Preview media"), false);
    assert.equal(api.mediaCalls.length, 1);
    assert.equal(api.mediaCalls[0].url, mediaUrl({}, "video"));
    for (const call of api.calls) {
      const path = new URL(call.url).pathname;
      if (path.includes("/previews/")) {
        assert.equal(path, `/topics/${TOPIC}/outputs/Video/revisions/${REV}/previews/${JOB}/video`);
      }
    }

    const captions = await request(ctx.port, {
      path: `/session/${ctx.launch}/captions`,
      headers: { cookie: ctx.cookie },
    });
    assertSanitized(captions, 404, sanitized[404]);
    assert.equal(api.mediaCalls.length, 2);
    assert.equal(api.mediaCalls[1].url, mediaUrl({}, "captions"));
  } finally {
    await ctx.close();
  }
});

test("AC-10: an upstream 400 or 409 keeps its own meaning without relaying the API body", async () => {
  const cases = [
    [400, "bad range"],
    [409, "the cut is not ready"],
  ];
  for (const [status, detail] of cases) {
    const api = createApi({
      media: () => jsonAnswer(status, { ret: -status, error: detail }),
    });
    const ctx = await startPaired({ api });
    try {
      const response = await request(ctx.port, {
        path: `/session/${ctx.launch}/video`,
        headers: { cookie: ctx.cookie },
      });
      assertSanitized(response, status, sanitized[status]);
      assert.equal(response.body.toString("utf8").includes(detail), false);
      assert.equal(api.mediaCalls.length, 1);
    } finally {
      await ctx.close();
    }
  }
});

// --- AC-11 -----------------------------------------------------------------

test("AC-11: a client disconnect cancels the upstream media read", async () => {
  let upstreamSignal;
  const stalled = stalledBody();
  const api = createApi({
    media: (kind, init) => {
      upstreamSignal = init.signal;
      return videoOf(stalled.stream);
    },
  });
  const ctx = await startPaired({ api });
  let client;
  try {
    client = await streamClient(ctx.port, `/session/${ctx.launch}/video`, {
      cookie: ctx.cookie,
    });
    assert.equal(client.status, 200);
    await waitFor(() => client.chunks.length > 0, 3000, "the first media chunk");
    assert.equal(upstreamSignal.aborted, false);

    client.req.destroy();
    await waitFor(
      () => upstreamSignal.aborted === true && stalled.state.cancelled === true,
      3000,
      "the upstream read to be cancelled",
    );
  } finally {
    client?.req.destroy();
    await ctx.close();
  }
});

test("AC-11: a client disconnect before upstream headers cancels the pending media read", async () => {
  let upstreamSignal;
  let release;
  const api = createApi({
    media: (kind, init) => {
      upstreamSignal = init.signal;
      return new Promise((resolve) => {
        release = () => resolve(videoOf(streamOf([VIDEO_BYTES])));
      });
    },
  });
  const ctx = await startPaired({ api });
  const req = http.request({
    host: "127.0.0.1",
    port: ctx.port,
    path: `/session/${ctx.launch}/video`,
    method: "GET",
    headers: { host: HOST, cookie: ctx.cookie },
    agent: false,
  });
  req.on("error", () => {});
  try {
    req.end();
    await waitFor(
      () => upstreamSignal !== undefined,
      3000,
      "the upstream media call",
    );
    assert.equal(api.mediaCalls.length, 1);
    assert.equal(upstreamSignal.aborted, false);

    // The phone leaves while the upstream answer is still pending.
    req.destroy();
    await waitFor(
      () => upstreamSignal.aborted === true,
      3000,
      "the pending upstream signal to abort",
    );
  } finally {
    req.destroy();
    if (release) release();
    await waitFor(
      () => ctx.state.streams.size === 0,
      3000,
      "the media stream cleanup",
    );
    await ctx.close();
  }
});

test("AC-11: listener shutdown closes live streams and cancels upstream reads", async () => {
  let upstreamSignal;
  const stalled = stalledBody();
  const api = createApi({
    media: (kind, init) => {
      upstreamSignal = init.signal;
      return videoOf(stalled.stream);
    },
  });
  const ctx = await startPaired({ api });
  try {
    const client = await streamClient(ctx.port, `/session/${ctx.launch}/video`, {
      cookie: ctx.cookie,
    });
    assert.equal(client.status, 200);
    await waitFor(() => client.chunks.length > 0, 3000, "the first media chunk");
    assert.equal(upstreamSignal.aborted, false);

    await ctx.close();
    await waitFor(
      () => upstreamSignal.aborted === true && stalled.state.cancelled === true,
      3000,
      "the upstream read to be cancelled by shutdown",
    );
    await waitFor(() => client.aborted || client.ended, 3000, "the client stream to close");
    assert.deepEqual(client.received(), VIDEO_BYTES.subarray(0, 16));
  } finally {
    await ctx.close();
  }
});

// --- AC-12 -----------------------------------------------------------------

test("AC-12: a midstream upstream failure terminates playback without error text or a replay", async () => {
  const first = VIDEO_BYTES.subarray(0, 16);
  const upstream = controllableBody([first]);
  const api = createApi({ media: () => videoOf(upstream.stream) });
  const ctx = await startPaired({ api });
  let client;
  try {
    client = await streamClient(ctx.port, `/session/${ctx.launch}/video`, {
      cookie: ctx.cookie,
    });
    assert.equal(client.status, 200);
    assert.equal(client.headers["content-length"], String(VIDEO_BYTES.length));
    await waitFor(() => client.chunks.length > 0, 3000, "the first media chunk");
    assert.equal(client.aborted, false);

    // The upstream fails only once the phone holds the head and one chunk, so
    // the failure is unambiguously mid-stream and never a lost head.
    upstream.fail();
    await waitFor(() => client.aborted, 3000, "the terminated response");

    assert.equal(client.ended, false);
    assert.deepEqual(client.received(), first);
    const text = client.received().toString("utf8");
    assert.equal(text.includes("error"), false);
    assert.equal(text.includes("upstream"), false);
    assert.equal(api.mediaCalls.length, 1);
    assert.equal(api.calls.length, 1, "one exact media read and no replay");
  } finally {
    client?.req.destroy();
    await ctx.close();
  }
});

test("AC-12: a body that stalls past the per-call deadline is terminated without extra bytes", async () => {
  let upstreamSignal;
  const stalled = stalledBody([VIDEO_BYTES.subarray(0, 16)]);
  const api = createApi({
    media: (kind, init) => {
      upstreamSignal = init.signal;
      return videoOf(stalled.stream);
    },
  });
  const ctx = await startPaired({ api, timeoutMs: 150 });
  let client;
  try {
    client = await streamClient(ctx.port, `/session/${ctx.launch}/video`, {
      cookie: ctx.cookie,
    });
    assert.equal(client.status, 200);
    await waitFor(() => client.chunks.length > 0, 3000, "the first media chunk");
    await waitFor(() => client.aborted, 3000, "the terminated response");
    assert.equal(client.ended, false);
    assert.deepEqual(client.received(), VIDEO_BYTES.subarray(0, 16));
    assert.equal(upstreamSignal.aborted, true);
    assert.equal(stalled.state.cancelled, true);
    assert.equal(api.mediaCalls.length, 1);
  } finally {
    client?.req.destroy();
    await ctx.close();
  }
});
