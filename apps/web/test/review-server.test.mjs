// US-003 — pair a phone with the private review listener.
// The launcher and listener run over injected ephemeral loopback ports with
// synthetic API projections, injected clocks and a spying terminal, so no
// tunnel, provider, credentials or port 8090 reservation is needed.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import {
  randomBytes as nodeRandomBytes,
  timingSafeEqual,
} from "node:crypto";

import {
  COOKIE_NAME,
  MAX_BODY_BYTES,
  REVIEW_HOST,
  REVIEW_PORT,
  SESSION_TTL_MS,
  createReviewServer,
  listenOn,
  parseReviewOrigin,
  pickProjection,
} from "../review/server.mjs";
import { runReview } from "../review/cli.mjs";
import { MAX_POSITION_MS, ReviewError } from "../review/target.mjs";
import { DecisionError, createSubmitter } from "../review/decision.mjs";

const TOPIC = "11111111-1111-4111-8111-111111111111";
const REV = "22222222-2222-4222-8222-222222222222";
const JOB = "33333333-3333-4333-8333-333333333333";
const OTHER_TOPIC = "11111111-1111-4111-8111-111111111112";
const OTHER_REV = "22222222-2222-4222-8222-222222222223";
const OTHER_JOB = "33333333-3333-4333-8333-333333333334";

const ORIGIN = "https://review.example.test/";
const HOST = "review.example.test";
const ORIGIN_HEADER = "https://review.example.test";
const T0 = Date.parse("2026-12-25T10:00:00Z");
const EXPIRES_AT = new Date(T0 + SESSION_TTL_MS).toISOString();
const OTHER_LAUNCH = "AAAAAAAAAAAAAAAAAAAAAA";

const postTarget = () => ({ kind: "Post", topicId: TOPIC, revisionId: REV });
const cutTarget = () => ({
  kind: "Video",
  topicId: TOPIC,
  revisionId: REV,
  jobId: JOB,
});

// --- fixtures --------------------------------------------------------------

const postProjection = (over = {}) => ({
  kind: "Post",
  topicId: TOPIC,
  revisionId: REV,
  version: 2,
  text: "Saved review text.",
  editorial: { status: "In review" },
  canDecide: true,
  blockedBy: null,
  ...over,
});

const cutProjection = (over = {}) => ({
  kind: "Video",
  topicId: TOPIC,
  revisionId: REV,
  version: 3,
  jobId: JOB,
  scriptStatus: "Approved",
  decision: null,
  canDecide: true,
  blockedBy: null,
  ...over,
});

const confirmedPost = () =>
  postProjection({ editorial: { status: "Approved" }, canDecide: false });

const confirmedCut = () =>
  cutProjection({ decision: { status: "Approved" }, canDecide: false });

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

function captureStream() {
  const chunks = [];
  return {
    chunks,
    text: () => chunks.join(""),
    write(text) {
      chunks.push(String(text));
      return true;
    },
  };
}

function fakeTerminal({ interactive = true } = {}) {
  const secrets = [];
  return {
    secrets,
    isInteractive: () => interactive,
    writeSecret(text) {
      if (!interactive) throw new Error("not a terminal");
      secrets.push(String(text));
      return true;
    },
  };
}

function fakeSignals() {
  const map = new Map();
  return {
    on(name, fn) {
      map.set(name, [...(map.get(name) ?? []), fn]);
    },
    off(name, fn) {
      map.set(name, (map.get(name) ?? []).filter((item) => item !== fn));
    },
    emit(name) {
      for (const fn of [...(map.get(name) ?? [])]) fn();
    },
    count(name) {
      return (map.get(name) ?? []).length;
    },
  };
}

function fakeTimer() {
  const timers = [];
  return {
    timers,
    setTimer(callback, delay) {
      const entry = { callback, delay, cancelled: false };
      timers.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  };
}

// --- HTTP harness ----------------------------------------------------------

function request(
  port,
  { method = "GET", path = "/", headers = {}, body, chunked = false } = {},
) {
  return new Promise((resolve, reject) => {
    const payload =
      body === undefined
        ? null
        : Buffer.isBuffer(body)
          ? body
          : Buffer.from(String(body), "utf8");
    const allHeaders = { host: HOST, ...headers };
    if (payload && !chunked && allHeaders["content-length"] === undefined) {
      allHeaders["content-length"] = String(payload.length);
    }
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: allHeaders,
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const pairHeaders = (extra = {}) => ({
  host: HOST,
  origin: ORIGIN_HEADER,
  "content-type": "application/json",
  ...extra,
});

const sessionHeaders = (cookie, extra = {}) => ({
  host: HOST,
  cookie,
  ...extra,
});

const decisionHeaders = (cookie, extra = {}) => ({
  host: HOST,
  origin: ORIGIN_HEADER,
  cookie,
  "content-type": "application/json",
  ...extra,
});

function pair(port, code, extra = {}) {
  return request(port, {
    method: "POST",
    path: "/pair",
    headers: pairHeaders(extra),
    body: JSON.stringify({ code }),
  });
}

function cookieHeaderFrom(response) {
  const setCookies = response.headers["set-cookie"];
  assert.ok(Array.isArray(setCookies), "expected a Set-Cookie header");
  assert.equal(setCookies.length, 1, "expected exactly one Set-Cookie header");
  return setCookies[0].split(";")[0];
}

function rawExchange(port, text) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write(text);
    });
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
    });
    socket.on("end", () => resolve(data));
    socket.on("close", () => resolve(data));
    socket.on("error", () => resolve(data));
  });
}

function cookieValueFrom(response) {
  const [name, value] = cookieHeaderFrom(response).split("=");
  assert.equal(name, COOKIE_NAME);
  return value;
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

// --- listener harness ------------------------------------------------------

async function startListener({
  target = postTarget(),
  projection = postProjection(),
  confirmed = confirmedPost(),
  readTarget,
  submitDecision,
  clock = fakeClock(),
  randomBytes = nodeRandomBytes,
  origin = ORIGIN,
} = {}) {
  const readCalls = [];
  const submitCalls = [];
  const read = async (pinned) => {
    readCalls.push(pinned);
    if (readTarget) return readTarget(pinned, readCalls.length);
    return typeof projection === "function"
      ? projection(pinned, readCalls.length)
      : projection;
  };
  const submit = async (pinned, body) => {
    submitCalls.push({ target: pinned, body });
    if (submitDecision) return submitDecision(pinned, body, submitCalls.length);
    return typeof confirmed === "function"
      ? confirmed(pinned, body, submitCalls.length)
      : confirmed;
  };
  const instance = createReviewServer({
    target,
    origin,
    clock,
    randomBytes,
    readTarget: read,
    submitDecision: submit,
  });
  await listenOn(instance.server, 0, "127.0.0.1");
  const port = instance.server.address().port;
  return {
    ...instance,
    port,
    clock,
    readCalls,
    submitCalls,
  };
}

async function startPaired(options = {}) {
  const listener = await startListener(options);
  const pairing = await pair(listener.port, listener.state.code);
  assert.equal(pairing.status, 204, "expected the fixture to pair");
  const cookie = cookieHeaderFrom(pairing);
  return { ...listener, cookie, pairing };
}

// --- CLI harness -----------------------------------------------------------

function launchCli(options = {}) {
  const stdout = captureStream();
  const stderr = captureStream();
  let printedResolve;
  const printed = new Promise((resolve) => {
    printedResolve = resolve;
  });
  const baseWrite = stdout.write;
  stdout.write = (text) => {
    const result = baseWrite(text);
    if (printedResolve && String(text).startsWith("Review ")) {
      printedResolve();
      printedResolve = null;
    }
    return result;
  };
  const terminal = options.terminal ?? fakeTerminal();
  const signals = options.signals ?? fakeSignals();
  const timer = options.timer ?? fakeTimer();
  const clock = options.clock ?? fakeClock();
  const readCalls = [];
  const submitCalls = [];
  const listenCalls = [];
  const serverRef = { value: null };
  const readImpl = async (pinned) => {
    readCalls.push(pinned);
    if (options.readTarget) {
      return options.readTarget(pinned, readCalls.length, clock);
    }
    return options.projection ?? postProjection();
  };
  const submitImpl = async (pinned, body) => {
    submitCalls.push({ target: pinned, body });
    if (options.submitDecision) {
      return options.submitDecision(pinned, body, submitCalls.length, clock);
    }
    return options.confirmed ?? confirmedPost();
  };
  const listen = async (server, port, host) => {
    listenCalls.push({ server, port, host });
    serverRef.value = server;
    if (options.listen) return options.listen(server, port, host);
    // The production default is observed through the spy alone: never reserve
    // port 8090. Only a test-injected port (0 or a conflict port) really binds.
    if (options.port === undefined) return;
    return listenOn(server, port, host);
  };
  const promise = runReview({
    argv: options.argv ?? ["--post", TOPIC, REV],
    env: options.env ?? { VEYRA_REVIEW_ORIGIN: ORIGIN },
    stdout,
    stderr,
    terminal,
    signals,
    clock,
    randomBytes: options.randomBytes ?? nodeRandomBytes,
    readTarget: readImpl,
    submitDecision: submitImpl,
    listen,
    port: options.port ?? REVIEW_PORT,
    host: options.host ?? REVIEW_HOST,
    setTimer: timer.setTimer,
  });
  return {
    promise,
    stdout,
    stderr,
    terminal,
    signals,
    timer,
    clock,
    readCalls,
    submitCalls,
    listenCalls,
    printed,
    serverRef,
  };
}

function codeFromTerminal(terminal) {
  assert.equal(terminal.secrets.length, 1, "the code must be shown once");
  const match = terminal.secrets[0].match(/[A-Za-z0-9_-]{22}/);
  assert.ok(match, `expected a base64url code in ${terminal.secrets[0]}`);
  return match[0];
}

function countOf(text, needle) {
  return text.split(needle).length - 1;
}

async function stopCli(harness) {
  harness.signals.emit("SIGINT");
  return harness.promise;
}

// --- AC-1 ------------------------------------------------------------------

test("AC-1: a Post launch reads the pinned target once before observing 127.0.0.1:8090", async () => {
  const events = [];
  const harness = launchCli({
    events,
    readTarget: async () => {
      events.push("read");
      return postProjection();
    },
    listen: async (server, port, host) => {
      events.push(`listen:${host}:${port}`);
    },
  });
  await harness.printed;
  assert.deepEqual(events, ["read", "listen:127.0.0.1:8090"]);
  assert.equal(harness.readCalls.length, 1);
  assert.deepEqual(harness.readCalls[0], postTarget());
  assert.deepEqual(harness.listenCalls[0].port, REVIEW_PORT);
  assert.deepEqual(harness.listenCalls[0].host, REVIEW_HOST);
  assert.equal(await stopCli(harness), 0);
});

test("AC-1: a cut launch reads the pinned Video target once before observing 127.0.0.1:8090", async () => {
  const events = [];
  const harness = launchCli({
    argv: ["--cut", TOPIC, REV, JOB],
    readTarget: async () => {
      events.push("read");
      return cutProjection();
    },
    listen: async (server, port, host) => {
      events.push(`listen:${host}:${port}`);
    },
  });
  await harness.printed;
  assert.deepEqual(events, ["read", "listen:127.0.0.1:8090"]);
  assert.equal(harness.readCalls.length, 1);
  assert.deepEqual(harness.readCalls[0], cutTarget());
  assert.equal(harness.listenCalls[0].port, REVIEW_PORT);
  assert.equal(await stopCli(harness), 0);
});

test("AC-1: test-only port injection permits an ephemeral loopback bind", async () => {
  const harness = launchCli({ port: 0 });
  await harness.printed;
  assert.equal(harness.listenCalls.length, 1);
  assert.equal(harness.listenCalls[0].port, 0);
  assert.equal(harness.listenCalls[0].host, "127.0.0.1");
  const address = harness.serverRef.value.address();
  assert.ok(address.port > 0);
  assert.equal(address.address, "127.0.0.1");
  const page = await request(address.port, { path: "/" });
  assert.equal(page.status, 200);
  assert.equal(await stopCli(harness), 0);
});

// --- AC-2 ------------------------------------------------------------------

const badCliCases = [
  ["missing origin", {}, ["--post", TOPIC, REV], { VEYRA_REVIEW_ORIGIN: undefined }],
  ["empty origin", {}, ["--post", TOPIC, REV], { VEYRA_REVIEW_ORIGIN: "" }],
  ["http origin", {}, ["--post", TOPIC, REV], { VEYRA_REVIEW_ORIGIN: "http://review.example.test" }],
  ["origin with path", {}, ["--post", TOPIC, REV], { VEYRA_REVIEW_ORIGIN: "https://review.example.test/base" }],
  ["origin with double slash", {}, ["--post", TOPIC, REV], { VEYRA_REVIEW_ORIGIN: "https://review.example.test//" }],
  ["origin with query", {}, ["--post", TOPIC, REV], { VEYRA_REVIEW_ORIGIN: "https://review.example.test/?x=1" }],
  ["origin with fragment", {}, ["--post", TOPIC, REV], { VEYRA_REVIEW_ORIGIN: "https://review.example.test/#x" }],
  ["origin with credentials", {}, ["--post", TOPIC, REV], { VEYRA_REVIEW_ORIGIN: "https://u:p@review.example.test" }],
  ["origin with trailing space", {}, ["--post", TOPIC, REV], { VEYRA_REVIEW_ORIGIN: "https://review.example.test " }],
  ["non-url origin", {}, ["--post", TOPIC, REV], { VEYRA_REVIEW_ORIGIN: "review.example.test" }],
  ["no arguments", {}, [], {}],
  ["unknown switch", {}, ["--video", TOPIC, REV], {}],
  ["post missing revision", {}, ["--post", TOPIC], {}],
  ["post with extra job", {}, ["--post", TOPIC, REV, JOB], {}],
  ["post with extra positional", {}, ["--post", TOPIC, REV, "extra"], {}],
  ["cut missing job", {}, ["--cut", TOPIC, REV], {}],
  ["cut extra argument", {}, ["--cut", TOPIC, REV, JOB, "extra"], {}],
  ["mixed switches", {}, ["--post", TOPIC, REV, "--cut"], {}],
  ["malformed topic", {}, ["--post", "nope", REV], {}],
  ["malformed revision", {}, ["--post", TOPIC, "22222222-2222-4222-8222-22222222222g"], {}],
  ["malformed cut job", {}, ["--cut", TOPIC, REV, "not-a-uuid"], {}],
];

for (const [label, options, argv, env] of badCliCases) {
  test(`AC-2: ${label} exits 2 without binding`, async () => {
    const harness = launchCli({
      ...options,
      argv,
      env: "VEYRA_REVIEW_ORIGIN" in env ? env : { VEYRA_REVIEW_ORIGIN: ORIGIN },
    });
    assert.equal(await harness.promise, 2);
    assert.equal(harness.listenCalls.length, 0);
    assert.equal(harness.readCalls.length, 0);
    assert.equal(harness.stdout.text(), "");
    assert.ok(harness.stderr.text().length > 0);
    assert.equal(harness.terminal.secrets.length, 0);
  });
}

test("AC-2: parseReviewOrigin normalizes an exact HTTPS origin and rejects extra parts", () => {
  assert.equal(parseReviewOrigin("https://review.example.test"), ORIGIN);
  assert.equal(parseReviewOrigin(ORIGIN), ORIGIN);
  assert.equal(parseReviewOrigin("https://review.example.test:8443/"), "https://review.example.test:8443/");
  assert.equal(parseReviewOrigin("http://review.example.test"), null);
  assert.equal(parseReviewOrigin("https://review.example.test/base"), null);
  assert.equal(parseReviewOrigin("https://review.example.test?x=1"), null);
  assert.equal(parseReviewOrigin("https://review.example.test#x"), null);
  assert.equal(parseReviewOrigin("https://u@review.example.test"), null);
  assert.equal(parseReviewOrigin(""), null);
  assert.equal(parseReviewOrigin(undefined), null);
});

// --- AC-3 ------------------------------------------------------------------

test("AC-3: a missing terminal exits 1 without binding or reading a target", async () => {
  const harness = launchCli({ terminal: fakeTerminal({ interactive: false }) });
  assert.equal(await harness.promise, 1);
  assert.equal(harness.listenCalls.length, 0);
  assert.equal(harness.readCalls.length, 0);
  assert.equal(harness.stdout.text(), "");
  assert.ok(harness.stderr.text().length > 0);
  assert.equal(harness.stderr.text().includes("Pairing code"), false);
});

test("AC-3: an ineligible target exits 1 with sanitized stderr and no bind", async () => {
  const harness = launchCli({
    projection: postProjection({
      editorial: { status: "Approved" },
      canDecide: false,
    }),
  });
  assert.equal(await harness.promise, 1);
  assert.equal(harness.readCalls.length, 1);
  assert.equal(harness.listenCalls.length, 0);
  assert.equal(harness.stdout.text(), "");
  assert.ok(harness.stderr.text().length > 0);
  assert.equal(harness.stderr.text().includes("Saved review text"), false);
  assert.equal(harness.stderr.text().includes(TOPIC), false);
});

test("AC-3: a failed target read exits 1 without disclosing upstream details", async () => {
  const harness = launchCli({
    readTarget: async () => {
      throw new ReviewError(503);
    },
  });
  assert.equal(await harness.promise, 1);
  assert.equal(harness.listenCalls.length, 0);
  assert.equal(harness.stdout.text(), "");
  assert.ok(harness.stderr.text().length > 0);
  assert.equal(harness.stderr.text().includes("SECRET"), false);

  const unexpected = launchCli({
    readTarget: async () => {
      throw new Error("ECONNREFUSED SECRET 127.0.0.1:8080");
    },
  });
  assert.equal(await unexpected.promise, 1);
  assert.equal(unexpected.stderr.text().includes("SECRET"), false);
  assert.equal(unexpected.stderr.text().includes("ECONNREFUSED"), false);
});

test("AC-3: an address conflict exits 1 with sanitized stderr and no code disclosure", async () => {
  const draws = [];
  const randomBytes = (size) => {
    const bytes = nodeRandomBytes(size);
    draws.push(bytes.toString("base64url"));
    return bytes;
  };
  const harness = launchCli({
    randomBytes,
    listen: async () => {
      throw new Error("listen EADDRINUSE SECRET 127.0.0.1:8090");
    },
  });
  assert.equal(await harness.promise, 1);
  assert.equal(harness.stdout.text(), "");
  assert.equal(harness.terminal.secrets.length, 0);
  assert.ok(harness.stderr.text().length > 0);
  assert.equal(harness.stderr.text().includes("SECRET"), false);
  assert.equal(harness.stderr.text().includes("EADDRINUSE"), false);
  for (const value of draws) {
    assert.equal(harness.stderr.text().includes(value), false);
    assert.equal(harness.stdout.text().includes(value), false);
  }
});

test("AC-3: a real loopback port conflict exits 1", async () => {
  const blocker = http.createServer(() => {});
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const conflictPort = blocker.address().port;
  try {
    const harness = launchCli({ port: conflictPort });
    assert.equal(await harness.promise, 1);
    assert.equal(harness.stdout.text(), "");
    assert.ok(harness.stderr.text().length > 0);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
});

// --- AC-4 ------------------------------------------------------------------

test("AC-4: success prints the origin and fixed expiry to stdout and the code once only to the terminal", async () => {
  const clock = fakeClock(T0);
  const harness = launchCli({ clock, port: 0 });
  await harness.printed;
  const output = harness.stdout.text();
  assert.ok(output.includes(`Review ${ORIGIN} until ${EXPIRES_AT}`), output);
  assert.ok(output.split("\n").filter(Boolean).length >= 1);
  const code = codeFromTerminal(harness.terminal);
  assert.match(code, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(countOf(harness.terminal.secrets.join(""), code), 1);
  assert.equal(output.includes(code), false);
  assert.equal(countOf(output, "until"), 1);
  assert.equal(harness.terminal.secrets.join("").includes("Pairing code:"), true);
  assert.equal(harness.terminal.secrets.join("").includes("Review "), false);
  assert.equal(harness.stderr.text(), "");
  // The pairing page never repeats the terminal secret.
  const page = await request(harness.serverRef.value.address().port, {
    path: "/",
  });
  assert.equal(page.status, 200);
  assert.equal(page.body.includes(code), false);
  assert.equal(await stopCli(harness), 0);
});

// --- AC-5 ------------------------------------------------------------------

test("AC-5: GET / before pairing serves generic markup without target data", async () => {
  const listener = await startListener();
  try {
    const page = await request(listener.port, { path: "/" });
    assert.equal(page.status, 200);
    assert.match(page.headers["content-type"], /^text\/html/);
    assertPrivacyHeaders(page.headers);
    assert.match(page.body, /pair/i);
    for (const secret of [
      TOPIC,
      REV,
      JOB,
      "Saved review text.",
      "In review",
      listener.state.code,
      listener.state.cookie,
      listener.state.launch,
    ]) {
      assert.equal(page.body.includes(secret), false, secret);
    }
    assert.equal(listener.readCalls.length, 0);
  } finally {
    await listener.close();
  }
});

test("AC-5: every reply including errors carries the privacy headers and no CORS grant", async () => {
  const listener = await startPaired();
  try {
    const ok = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie),
    });
    assert.equal(ok.status, 200);
    assertPrivacyHeaders(ok.headers);

    const forbidden = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie, { host: "evil.test" }),
    });
    assert.equal(forbidden.status, 403);

    const notFound = await request(listener.port, { path: "/nope" });
    assert.equal(notFound.status, 404);

    const unauthorized = await request(listener.port, { path: "/session" });
    assert.equal(unauthorized.status, 401);

    const unsupported = await request(listener.port, {
      method: "POST",
      path: "/pair",
      headers: { host: HOST, origin: ORIGIN_HEADER, "content-type": "text/plain" },
      body: "{}",
    });
    assert.equal(unsupported.status, 415);

    const tooLarge = await request(listener.port, {
      method: "POST",
      path: "/pair",
      headers: pairHeaders(),
      body: "x".repeat(MAX_BODY_BYTES + 1024),
    });
    assert.equal(tooLarge.status, 413);

    const invalid = await request(listener.port, {
      method: "POST",
      path: "/pair",
      headers: pairHeaders(),
      body: "{",
    });
    assert.equal(invalid.status, 400);

    const page = await request(listener.port, { path: "/" });
    assert.equal(page.status, 200);

    for (const response of [
      ok,
      forbidden,
      notFound,
      unauthorized,
      unsupported,
      tooLarge,
      invalid,
      page,
    ]) {
      assertPrivacyHeaders(response.headers);
    }
    assert.equal(ok.body.includes("SECRET"), false);
    assert.equal(forbidden.body.includes("evil"), false);
  } finally {
    await listener.close();
  }
});

test("AC-5: a malformed HTTP request still answers with privacy headers", async () => {
  const listener = await startListener();
  try {
    const raw = await rawExchange(
      listener.port,
      `GET / HTTP/1.1\r\nHost: ${HOST}\r\nBad Header\r\n\r\n`,
    );
    assert.match(raw, /^HTTP\/1\.1 400/);
    assert.match(raw, /cache-control: no-store/i);
    assert.match(raw, /cross-origin-resource-policy: same-origin/i);
    assert.match(raw, /x-content-type-options: nosniff/i);
    assert.equal(raw.includes("access-control-allow-origin"), false);
  } finally {
    await listener.close();
  }
});

// --- AC-6 ------------------------------------------------------------------

test("AC-6: wrong Host, foreign Origin, cross-site metadata and missing write Origin return 403 before upstream", async () => {
  const listener = await startPaired();
  try {
    const wrongHostRead = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie, {
        host: "evil.test",
        "x-forwarded-host": HOST,
        forwarded: `host=${HOST}`,
      }),
    });
    assert.equal(wrongHostRead.status, 403);
    assertPrivacyHeaders(wrongHostRead.headers);
    assert.equal(listener.readCalls.length, 0);

    const wrongHostWrite = await request(listener.port, {
      method: "POST",
      path: `/session/${listener.state.launch}/decision`,
      headers: decisionHeaders(listener.cookie, {
        host: "evil.test",
        "x-forwarded-host": HOST,
      }),
      body: JSON.stringify({ status: "Approved" }),
    });
    assert.equal(wrongHostWrite.status, 403);
    assert.equal(listener.submitCalls.length, 0);

    const foreignOriginRead = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie, {
        origin: "https://evil.test",
      }),
    });
    assert.equal(foreignOriginRead.status, 403);
    assert.equal(listener.readCalls.length, 0);

    const foreignOriginPage = await request(listener.port, {
      path: "/",
      headers: { host: HOST, origin: "https://evil.test" },
    });
    assert.equal(foreignOriginPage.status, 403);
    assert.equal(foreignOriginPage.body.includes("Pair"), false);

    const crossSiteRead = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie, {
        "sec-fetch-site": "cross-site",
      }),
    });
    assert.equal(crossSiteRead.status, 403);
    assert.equal(listener.readCalls.length, 0);

    const sameSiteRead = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie, { "sec-fetch-site": "same-site" }),
    });
    assert.equal(sameSiteRead.status, 403);

    const missingWriteOrigin = await request(listener.port, {
      method: "POST",
      path: "/pair",
      headers: { host: HOST, "content-type": "application/json" },
      body: JSON.stringify({ code: listener.state.code }),
    });
    assert.equal(missingWriteOrigin.status, 403);
    assert.equal(missingWriteOrigin.headers["set-cookie"], undefined);

    const missingDecisionOrigin = await request(listener.port, {
      method: "POST",
      path: `/session/${listener.state.launch}/decision`,
      headers: {
        host: HOST,
        cookie: listener.cookie,
        "content-type": "application/json",
      },
      body: JSON.stringify({ status: "Approved" }),
    });
    assert.equal(missingDecisionOrigin.status, 403);
    assert.equal(listener.submitCalls.length, 0);

    // Forwarded routing headers never override the validated Host.
    const forwardedOnly = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie, {
        "x-forwarded-host": "evil.test",
        "x-forwarded-proto": "http",
        forwarded: "host=evil.test;proto=http",
      }),
    });
    assert.equal(forwardedOnly.status, 200);
    assert.equal(listener.readCalls.length, 1);

    // The correct write origin still pairs after the rejected attempts.
    const pairing = await pair(listener.port, listener.state.code);
    assert.equal(pairing.status, 401, "already paired");
  } finally {
    await listener.close();
  }
});

test("AC-6: guards run on host and origin before unknown routes", async () => {
  const listener = await startListener();
  try {
    const response = await request(listener.port, {
      path: "/api/topics",
      headers: { host: "evil.test" },
    });
    assert.equal(response.status, 403);

    const missingOriginPair = await request(listener.port, {
      method: "POST",
      path: "/pair",
      headers: { host: HOST, "content-type": "application/json" },
      body: JSON.stringify({ code: listener.state.code }),
    });
    assert.equal(missingOriginPair.status, 403);
    assert.equal(listener.state.paired, false);
    const accepted = await pair(listener.port, listener.state.code);
    assert.equal(accepted.status, 204);
  } finally {
    await listener.close();
  }
});

// --- AC-7 ------------------------------------------------------------------

test("AC-7: writes reject media type, then size, then JSON before dispatch", async () => {
  const listener = await startPaired();
  const path = `/session/${listener.state.launch}/decision`;
  try {
    const wrongMediaOversized = await request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie, {
        "content-type": "text/plain",
      }),
      body: "x".repeat(MAX_BODY_BYTES + 2048),
    });
    assert.equal(wrongMediaOversized.status, 415);

    const jsonOversized = await request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie),
      body: "x".repeat(MAX_BODY_BYTES + 1),
    });
    assert.equal(jsonOversized.status, 413);

    const exactCapMalformed = await request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie),
      body: "x".repeat(MAX_BODY_BYTES),
    });
    assert.equal(exactCapMalformed.status, 400);

    const malformed = await request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie),
      body: "{not json",
    });
    assert.equal(malformed.status, 400);

    const chunkedOversized = await request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie),
      body: "x".repeat(MAX_BODY_BYTES + 1),
      chunked: true,
    });
    assert.equal(chunkedOversized.status, 413);

    const missingType = await request(listener.port, {
      method: "POST",
      path,
      headers: {
        host: HOST,
        origin: ORIGIN_HEADER,
        cookie: listener.cookie,
      },
      body: JSON.stringify({ status: "Approved" }),
    });
    assert.equal(missingType.status, 415);

    const nonJsonType = await request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie, {
        "content-type": "application/jsonish",
      }),
      body: JSON.stringify({ status: "Approved" }),
    });
    assert.equal(nonJsonType.status, 415);

    assert.equal(listener.submitCalls.length, 0);

    const charsetAccepted = await request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie, {
        "content-type": "application/json; charset=utf-8",
      }),
      body: JSON.stringify({ status: "Approved" }),
    });
    assert.equal(charsetAccepted.status, 200);
    assert.equal(listener.submitCalls.length, 1);
  } finally {
    await listener.close();
  }
});

test("AC-7: pair writes reject media type, then size, then JSON without consuming the code", async () => {
  const listener = await startListener();
  try {
    const wrongMedia = await request(listener.port, {
      method: "POST",
      path: "/pair",
      headers: pairHeaders({
        "content-type": "application/x-www-form-urlencoded",
      }),
      body: "code=SECRET",
    });
    assert.equal(wrongMedia.status, 415);

    const oversized = await request(listener.port, {
      method: "POST",
      path: "/pair",
      headers: pairHeaders(),
      body: "x".repeat(MAX_BODY_BYTES + 1),
    });
    assert.equal(oversized.status, 413);

    const invalidJson = await request(listener.port, {
      method: "POST",
      path: "/pair",
      headers: pairHeaders(),
      body: "{",
    });
    assert.equal(invalidJson.status, 400);

    const extraKey = await request(listener.port, {
      method: "POST",
      path: "/pair",
      headers: pairHeaders(),
      body: JSON.stringify({ code: listener.state.code, extra: true }),
    });
    assert.equal(extraKey.status, 400);

    const nonString = await request(listener.port, {
      method: "POST",
      path: "/pair",
      headers: pairHeaders(),
      body: JSON.stringify({ code: 12345 }),
    });
    assert.equal(nonString.status, 400);

    assert.equal(listener.state.paired, false);
    const pairing = await pair(listener.port, listener.state.code);
    assert.equal(pairing.status, 204);
  } finally {
    await listener.close();
  }
});

// --- AC-8 ------------------------------------------------------------------

test("AC-8: five wrong codes close pairing until restart, and replay returns 401 without a cookie", async () => {
  const listener = await startListener();
  try {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const wrong = await pair(listener.port, "wrong-code-attempt-0000");
      assert.equal(wrong.status, 401);
      assert.equal(wrong.headers["set-cookie"], undefined);
      assertPrivacyHeaders(wrong.headers);
    }
    // Four wrong attempts still permit the issued code.
    const accepted = await pair(listener.port, listener.state.code);
    assert.equal(accepted.status, 204);
    const replay = await pair(listener.port, listener.state.code);
    assert.equal(replay.status, 401);
    assert.equal(replay.headers["set-cookie"], undefined);
  } finally {
    await listener.close();
  }

  const locking = await startListener();
  try {
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const wrong = await pair(locking.port, "wrong-code-attempt-0000");
      assert.equal(wrong.status, 401, `wrong attempt ${attempt}`);
      assert.equal(wrong.headers["set-cookie"], undefined);
    }
    assert.equal(locking.state.paired, false);
    const afterLock = await pair(locking.port, locking.state.code);
    assert.equal(afterLock.status, 401);
    assert.equal(afterLock.headers["set-cookie"], undefined);
    assert.equal(locking.state.paired, false);
    const anotherWrong = await pair(locking.port, "wrong-code-attempt-0001");
    assert.equal(anotherWrong.status, 401);
  } finally {
    await locking.close();
  }

  // Restart revokes the lock: a fresh listener accepts its fresh code.
  const restarted = await startListener();
  try {
    const accepted = await pair(restarted.port, restarted.state.code);
    assert.equal(accepted.status, 204);
  } finally {
    await restarted.close();
  }
});

test("AC-8: concurrent correct pairing produces one 204 with the specified independent cookie and refuses replay", async () => {
  const listener = await startListener();
  try {
    const [first, second] = await Promise.all([
      pair(listener.port, listener.state.code),
      pair(listener.port, listener.state.code),
    ]);
    const statuses = [first.status, second.status].sort();
    assert.deepEqual(statuses, [204, 401]);
    const accepted = first.status === 204 ? first : second;
    const refused = first.status === 401 ? first : second;
    assert.equal(refused.headers["set-cookie"], undefined);
    const setCookie = accepted.headers["set-cookie"];
    assert.equal(setCookie.length, 1);
    const cookie = setCookie[0];
    assert.ok(cookie.startsWith(`${COOKIE_NAME}=${listener.state.cookie}`), cookie);
    assert.ok(cookie.includes("; Path=/"), cookie);
    assert.ok(cookie.includes("; Secure"), cookie);
    assert.ok(cookie.includes("; HttpOnly"), cookie);
    assert.ok(cookie.includes("; SameSite=Strict"), cookie);
    assert.equal(cookie.includes("; Domain="), false);
    const maxAge = Number(cookie.match(/; Max-Age=(\d+)/)?.[1]);
    assert.ok(
      Number.isInteger(maxAge) && maxAge > 0 && maxAge <= SESSION_TTL_MS / 1000,
      `Max-Age ${maxAge}`,
    );
    assertPrivacyHeaders(accepted.headers);
    assert.notEqual(listener.state.cookie, listener.state.code);
    assert.notEqual(listener.state.cookie, listener.state.launch);
    assert.equal(listener.state.cookie.length, 22);
    const replay = await pair(listener.port, listener.state.code);
    assert.equal(replay.status, 401);
    assert.equal(replay.headers["set-cookie"], undefined);
  } finally {
    await listener.close();
  }
});

// --- AC-9 ------------------------------------------------------------------

test("AC-9: absent, wrong, duplicate or prior-launch cookies return 401 on private routes without upstream", async () => {
  const listener = await startPaired();
  const decisionPath = `/session/${listener.state.launch}/decision`;
  const body = JSON.stringify({ status: "Approved" });
  try {
    const absentRead = await request(listener.port, { path: "/session" });
    assert.equal(absentRead.status, 401);
    const absentWrite = await request(listener.port, {
      method: "POST",
      path: decisionPath,
      headers: {
        host: HOST,
        origin: ORIGIN_HEADER,
        "content-type": "application/json",
      },
      body,
    });
    assert.equal(absentWrite.status, 401);

    const wrongCookie = `${COOKIE_NAME}=wrongwrongwrongwrongwo`;
    const wrongRead = await request(listener.port, {
      path: "/session",
      headers: { host: HOST, cookie: wrongCookie },
    });
    assert.equal(wrongRead.status, 401);

    const duplicateValue = await request(listener.port, {
      path: "/session",
      headers: {
        host: HOST,
        cookie: `${listener.cookie}; ${listener.cookie}`,
      },
    });
    assert.equal(duplicateValue.status, 401);

    const duplicateHeader = await request(listener.port, {
      path: "/session",
      headers: {
        host: HOST,
        cookie: [listener.cookie, listener.cookie],
      },
    });
    assert.equal(duplicateHeader.status, 401);

    const wrongCookieWrite = await request(listener.port, {
      method: "POST",
      path: decisionPath,
      headers: decisionHeaders(wrongCookie),
      body,
    });
    assert.equal(wrongCookieWrite.status, 401);

    assert.equal(listener.readCalls.length, 0);
    assert.equal(listener.submitCalls.length, 0);
  } finally {
    await listener.close();
  }

  const first = await startPaired();
  const firstCookie = first.cookie;
  await first.close();

  const second = await startListener();
  try {
    const staleCookie = await request(second.port, {
      path: "/session",
      headers: { host: HOST, cookie: firstCookie },
    });
    assert.equal(staleCookie.status, 401);
    assert.equal(second.readCalls.length, 0);
  } finally {
    await second.close();
  }
});

// --- AC-10 -----------------------------------------------------------------

test("AC-10: a paired GET /session reads the pinned target and returns only the documented envelope", async () => {
  const listener = await startPaired({
    projection: postProjection({ private: "SECRET", extra: "SECRET" }),
  });
  try {
    const first = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie),
    });
    assert.equal(first.status, 200);
    assert.match(first.headers["content-type"], /^application\/json/);
    assertPrivacyHeaders(first.headers);
    const envelope = JSON.parse(first.body);
    assert.deepEqual(Object.keys(envelope).sort(), [
      "expiresAt",
      "launch",
      "target",
    ]);
    assert.equal(envelope.launch, listener.state.launch);
    assert.equal(envelope.expiresAt, EXPIRES_AT);
    assert.equal(new Date(envelope.expiresAt).toISOString(), EXPIRES_AT);
    assert.deepEqual(envelope.target, postProjection());
    assert.equal(first.body.includes("SECRET"), false);
    assert.equal(listener.readCalls.length, 1);
    assert.deepEqual(listener.readCalls[0], postTarget());

    const second = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie),
    });
    assert.equal(second.status, 200);
    const again = JSON.parse(second.body);
    assert.equal(again.launch, envelope.launch);
    assert.equal(again.expiresAt, envelope.expiresAt);
    assert.equal(listener.readCalls.length, 2);
    assert.deepEqual(listener.readCalls[1], postTarget());
  } finally {
    await listener.close();
  }
});

test("AC-10: a paired Video GET /session projects the documented Video fields", async () => {
  const listener = await startPaired({
    target: cutTarget(),
    projection: cutProjection(),
  });
  try {
    const response = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie),
    });
    assert.equal(response.status, 200);
    const envelope = JSON.parse(response.body);
    assert.deepEqual(envelope.target, cutProjection());
    assert.deepEqual(Object.keys(envelope.target).sort(), [
      "blockedBy",
      "canDecide",
      "decision",
      "jobId",
      "kind",
      "revisionId",
      "scriptStatus",
      "topicId",
      "version",
    ]);
  } finally {
    await listener.close();
  }
});

test("AC-10: GET /session rejects contradictory projections with 503", async () => {
  for (const projection of [
    postProjection({ canDecide: false }),
    postProjection({ blockedBy: "evidence", canDecide: true }),
    cutProjection({ decision: { status: "Approved" } }),
    cutProjection({ scriptStatus: "Draft", canDecide: false }),
    cutProjection({ blockedBy: "scripts" }),
  ]) {
    const listener = await startPaired({
      target: projection.kind === "Post" ? postTarget() : cutTarget(),
      projection,
    });
    try {
      const response = await request(listener.port, {
        path: "/session",
        headers: sessionHeaders(listener.cookie),
      });
      assert.equal(response.status, 503, JSON.stringify(projection));
      assertPrivacyHeaders(response.headers);
    } finally {
      await listener.close();
    }
  }
});

test("AC-10: GET /session maps read failures without relaying upstream details", async () => {
  for (const [error, status] of [
    [new ReviewError(400), 400],
    [new ReviewError(404), 404],
    [new ReviewError(409), 409],
    [new ReviewError(503), 503],
    [new Error("UPSTREAM SECRET"), 503],
  ]) {
    const listener = await startPaired({
      readTarget: async () => {
        throw error;
      },
    });
    try {
      const response = await request(listener.port, {
        path: "/session",
        headers: sessionHeaders(listener.cookie),
      });
      assert.equal(response.status, status, error.message);
      assertPrivacyHeaders(response.headers);
      assert.equal(response.body.includes("SECRET"), false);
    } finally {
      await listener.close();
    }
  }
});

// --- AC-11 -----------------------------------------------------------------

test("AC-11: a matching decision POST calls submitDecision once with the pinned target and supplied body", async () => {
  const listener = await startPaired({
    submitDecision: async () => ({
      ...confirmedPost(),
      extra: "SECRET",
    }),
  });
  const body = { status: "Approved" };
  try {
    const response = await request(listener.port, {
      method: "POST",
      path: `/session/${listener.state.launch}/decision`,
      headers: decisionHeaders(listener.cookie),
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    assertPrivacyHeaders(response.headers);
    assert.equal(listener.submitCalls.length, 1);
    assert.deepEqual(listener.submitCalls[0].target, postTarget());
    assert.deepEqual(listener.submitCalls[0].body, body);
    const envelope = JSON.parse(response.body);
    assert.deepEqual(Object.keys(envelope).sort(), [
      "expiresAt",
      "launch",
      "target",
    ]);
    assert.equal(envelope.launch, listener.state.launch);
    assert.equal(envelope.expiresAt, EXPIRES_AT);
    assert.deepEqual(envelope.target, confirmedPost());
    assert.equal(response.body.includes("SECRET"), false);
  } finally {
    await listener.close();
  }
});

test("AC-11: a matching Video feedback decision passes the supplied body once and returns the confirmed envelope", async () => {
  const submitted = {
    status: "Changes requested",
    note: "  Hold the result  ",
    positionMs: 12340,
  };
  const confirmed = confirmedCut();
  const listener = await startPaired({
    target: cutTarget(),
    projection: cutProjection(),
    submitDecision: async () => confirmed,
  });
  try {
    const response = await request(listener.port, {
      method: "POST",
      path: `/session/${listener.state.launch}/decision`,
      headers: decisionHeaders(listener.cookie),
      body: JSON.stringify(submitted),
    });
    assert.equal(response.status, 200);
    assert.equal(listener.submitCalls.length, 1);
    assert.deepEqual(listener.submitCalls[0].target, cutTarget());
    assert.deepEqual(listener.submitCalls[0].body, submitted);
    assert.deepEqual(JSON.parse(response.body).target, confirmed);
  } finally {
    await listener.close();
  }
});

test("AC-11: concurrent submissions receive 409 without changing the recovery lock", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const listener = await startPaired({
    submitDecision: async (_target, _body, callIndex) => {
      if (callIndex === 1) {
        await gate;
        return confirmedPost();
      }
      return confirmedPost();
    },
  });
  const path = `/session/${listener.state.launch}/decision`;
  const post = () =>
    request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie),
      body: JSON.stringify({ status: "Approved" }),
    });
  try {
    const firstPromise = post();
    // Wait until the first write is accepted and parked in flight.
    while (listener.submitCalls.length < 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const contended = await post();
    assert.equal(contended.status, 409);
    assertPrivacyHeaders(contended.headers);
    assert.equal(listener.submitCalls.length, 1);

    release();
    const first = await firstPromise;
    assert.equal(first.status, 200);

    const afterContention = await post();
    assert.equal(afterContention.status, 200);
    assert.equal(listener.submitCalls.length, 2);
  } finally {
    release();
    await listener.close();
  }
});

test("AC-11: invalid decision bodies produce 400 before dispatch", async () => {
  const listener = await startPaired();
  const path = `/session/${listener.state.launch}/decision`;
  const cases = [
    ["array body", [{ status: "Approved" }]],
    ["null body", null],
    ["In review", { status: "In review" }],
    ["approval with note", { status: "Approved", note: "Hold" }],
    ["approval with extra key", { status: "Approved", extra: true }],
    ["approval with position", { status: "Approved", positionMs: 0 }],
    ["feedback without note", { status: "Changes requested" }],
    ["Post feedback with timestamp", { status: "Changes requested", note: "Hold", positionMs: 5 }],
    ["overlong note", { status: "Changes requested", note: "a".repeat(501) }],
    ["blank note", { status: "Changes requested", note: "   " }],
    ["NUL note", { status: "Changes requested", note: "a\u0000b" }],
  ];
  try {
    for (const [label, body] of cases) {
      const response = await request(listener.port, {
        method: "POST",
        path,
        headers: decisionHeaders(listener.cookie),
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400, label);
      assert.equal(listener.submitCalls.length, 0, label);
    }
  } finally {
    await listener.close();
  }
});

test("AC-11: cut decision validation rejects malformed positions before dispatch", async () => {
  const listener = await startPaired({
    target: cutTarget(),
    projection: cutProjection(),
    confirmed: confirmedCut,
  });
  const path = `/session/${listener.state.launch}/decision`;
  const cases = [
    ["missing", { status: "Changes requested", note: "Hold" }],
    ["fractional", { status: "Changes requested", note: "Hold", positionMs: 1.5 }],
    ["negative", { status: "Changes requested", note: "Hold", positionMs: -1 }],
    ["string", { status: "Changes requested", note: "Hold", positionMs: "10" }],
    ["too large", { status: "Changes requested", note: "Hold", positionMs: MAX_POSITION_MS + 1 }],
    ["blank cut note", { status: "Changes requested", note: "  ", positionMs: 0 }],
    ["overlong trimmed", { status: "Changes requested", note: `  ${"a".repeat(501)}  `, positionMs: 0 }],
  ];
  try {
    for (const [label, body] of cases) {
      const response = await request(listener.port, {
        method: "POST",
        path,
        headers: decisionHeaders(listener.cookie),
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400, label);
      assert.equal(listener.submitCalls.length, 0, label);
    }
    const accepted = await request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie),
      body: JSON.stringify({
        status: "Changes requested",
        note: "Hold",
        positionMs: 0,
      }),
    });
    assert.equal(accepted.status, 200);
    assert.equal(listener.submitCalls.length, 1);
  } finally {
    await listener.close();
  }
});

// --- AC-12 -----------------------------------------------------------------

test("AC-12: a stale launch ID yields 409 without locking or dispatch even with a valid cookie", async () => {
  const listener = await startPaired();
  const body = JSON.stringify({ status: "Approved" });
  try {
    const stale = await request(listener.port, {
      method: "POST",
      path: `/session/${OTHER_LAUNCH}/decision`,
      headers: decisionHeaders(listener.cookie),
      body,
    });
    assert.equal(stale.status, 409);
    assertPrivacyHeaders(stale.headers);
    assert.equal(listener.submitCalls.length, 0);

    // Authentication precedes launch matching.
    const unauthenticated = await request(listener.port, {
      method: "POST",
      path: `/session/${OTHER_LAUNCH}/decision`,
      headers: decisionHeaders("__Host-veyra-review=wrong"),
      body,
    });
    assert.equal(unauthenticated.status, 401);

    const valid = await request(listener.port, {
      method: "POST",
      path: `/session/${listener.state.launch}/decision`,
      headers: decisionHeaders(listener.cookie),
      body,
    });
    assert.equal(valid.status, 200);
    assert.equal(listener.submitCalls.length, 1);
  } finally {
    await listener.close();
  }
});

test("AC-12: unknown verbs, queries, encoded aliases and studio or worker routes return 404", async () => {
  const listener = await startPaired();
  const launch = listener.state.launch;
  const cases = [
    ["GET /pair", "GET", "/pair"],
    ["PUT /session", "PUT", "/session"],
    ["POST /session", "POST", "/session"],
    ["DELETE /", "DELETE", "/"],
    ["GET decision path", "GET", `/session/${launch}/decision`],
    ["GET bare launch", "GET", `/session/${launch}`],
    ["POST trailing slash", "POST", `/session/${launch}/decision/`],
    ["GET /session trailing slash", "GET", "/session/"],
    ["GET /session query", "GET", "/session?x=1"],
    ["GET / query", "GET", "/?x=1"],
    ["POST /pair query", "POST", "/pair?code=1"],
    ["encoded session", "GET", "/%73ession"],
    ["encoded slash", "GET", "/session%2F"],
    ["encoded launch", "POST", `/session/%31%32/decision`],
    ["double slash", "GET", "//session"],
    ["studio topics", "GET", "/api/topics"],
    ["studio outputs", "GET", `/topics/${TOPIC}/outputs/Post/revisions`],
    ["studio decisions", "POST", `/topics/${TOPIC}/outputs/Post/decisions`],
    ["worker route", "POST", "/render-jobs"],
    ["worker preview", "GET", "/preview-jobs/123"],
  ];
  try {
    for (const [label, method, path] of cases) {
      const response = await request(listener.port, {
        method,
        path,
        headers: decisionHeaders(listener.cookie),
        body: method === "GET" || method === "DELETE" ? undefined : "{}",
      });
      assert.equal(response.status, 404, label);
      assertPrivacyHeaders(response.headers);
    }
    assert.equal(listener.readCalls.length, 0);
    assert.equal(listener.submitCalls.length, 0);
  } finally {
    await listener.close();
  }
});

// --- AC-13 -----------------------------------------------------------------

test("AC-13: an upstream conflict locks writes until a fresh successful session read", async () => {
  let mode = "conflict";
  const listener = await startPaired({
    submitDecision: async () => {
      if (mode === "conflict") throw new DecisionError(409);
      return confirmedPost();
    },
  });
  const path = `/session/${listener.state.launch}/decision`;
  const post = () =>
    request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie),
      body: JSON.stringify({ status: "Approved" }),
    });
  try {
    const conflict = await post();
    assert.equal(conflict.status, 409);
    assert.equal(listener.submitCalls.length, 1);

    mode = "ok";
    const blocked = await post();
    assert.equal(blocked.status, 409);
    assert.equal(listener.submitCalls.length, 1);
    assertPrivacyHeaders(blocked.headers);

    // A local stale-launch response does not alter the lock.
    const stale = await request(listener.port, {
      method: "POST",
      path: `/session/${OTHER_LAUNCH}/decision`,
      headers: decisionHeaders(listener.cookie),
      body: JSON.stringify({ status: "Approved" }),
    });
    assert.equal(stale.status, 409);
    assert.equal(listener.submitCalls.length, 1);

    const reload = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie),
    });
    assert.equal(reload.status, 200);
    assert.equal(listener.readCalls.length, 1);

    const recovered = await post();
    assert.equal(recovered.status, 200);
    assert.equal(listener.submitCalls.length, 2);
  } finally {
    await listener.close();
  }
});

test("AC-13: an uncertain write locks writes until a fresh session read", async () => {
  let mode = "uncertain";
  const listener = await startPaired({
    submitDecision: async () => {
      if (mode === "uncertain") throw new DecisionError(503);
      return confirmedPost();
    },
  });
  const path = `/session/${listener.state.launch}/decision`;
  const post = () =>
    request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie),
      body: JSON.stringify({ status: "Approved" }),
    });
  try {
    const failed = await post();
    assert.equal(failed.status, 503);
    assert.equal(listener.submitCalls.length, 1);
    mode = "ok";
    const locked = await post();
    assert.equal(locked.status, 409);
    assert.equal(listener.submitCalls.length, 1);

    const reload = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie),
    });
    assert.equal(reload.status, 200);
    const recovered = await post();
    assert.equal(recovered.status, 200);
    assert.equal(listener.submitCalls.length, 2);
  } finally {
    await listener.close();
  }
});

test("AC-13: a late earlier session read cannot unlock writes", async () => {
  let releaseRead;
  const gate = new Promise((resolve) => {
    releaseRead = resolve;
  });
  let readCalls = 0;
  let submitCalls = 0;
  const listener = await startPaired({
    readTarget: async () => {
      readCalls += 1;
      if (readCalls === 1) {
        await gate;
        return postProjection();
      }
      return postProjection();
    },
    submitDecision: async () => {
      submitCalls += 1;
      if (submitCalls === 1) throw new DecisionError(409);
      return confirmedPost();
    },
  });
  const path = `/session/${listener.state.launch}/decision`;
  const post = () =>
    request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie),
      body: JSON.stringify({ status: "Approved" }),
    });
  try {
    const earlyRead = request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie),
    });
    while (listener.readCalls.length < 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const conflict = await post();
    assert.equal(conflict.status, 409);

    releaseRead();
    const early = await earlyRead;
    assert.equal(early.status, 200);

    const stillLocked = await post();
    assert.equal(stillLocked.status, 409);
    assert.equal(listener.submitCalls.length, 1);

    const fresh = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie),
    });
    assert.equal(fresh.status, 200);
    const recovered = await post();
    assert.equal(recovered.status, 200);
    assert.equal(listener.submitCalls.length, 2);
  } finally {
    releaseRead();
    await listener.close();
  }
});

test("AC-13: a malformed decision acknowledgement locks writes until a fresh session read", async () => {
  let mode = "malformed";
  const listener = await startPaired({
    submitDecision: async () => {
      if (mode === "malformed") {
        return postProjection({ topicId: OTHER_TOPIC, private: "SECRET" });
      }
      return confirmedPost();
    },
  });
  const path = `/session/${listener.state.launch}/decision`;
  const post = () =>
    request(listener.port, {
      method: "POST",
      path,
      headers: decisionHeaders(listener.cookie),
      body: JSON.stringify({ status: "Approved" }),
    });
  try {
    const malformed = await post();
    assert.equal(malformed.status, 503);
    assert.equal(malformed.body.includes("SECRET"), false);
    assert.equal(listener.submitCalls.length, 1);

    mode = "ok";
    const locked = await post();
    assert.equal(locked.status, 409);
    assert.equal(listener.submitCalls.length, 1);

    const reload = await request(listener.port, {
      path: "/session",
      headers: sessionHeaders(listener.cookie),
    });
    assert.equal(reload.status, 200);
    const recovered = await post();
    assert.equal(recovered.status, 200);
    assert.equal(listener.submitCalls.length, 2);
  } finally {
    await listener.close();
  }
});

test("AC-13: determined upstream failures other than 409 do not lock writes", async () => {
  for (const status of [400, 404]) {
    let fail = true;
    const listener = await startPaired({
      submitDecision: async () => {
        if (fail) {
          fail = false;
          throw new DecisionError(status);
        }
        return confirmedPost();
      },
    });
    try {
      const post = () =>
        request(listener.port, {
          method: "POST",
          path: `/session/${listener.state.launch}/decision`,
          headers: decisionHeaders(listener.cookie),
          body: JSON.stringify({ status: "Approved" }),
        });
      const rejected = await post();
      assert.equal(rejected.status, status);
      const retried = await post();
      assert.equal(retried.status, 200, String(status));
      assert.equal(listener.submitCalls.length, 2);
    } finally {
      await listener.close();
    }
  }
});

// --- AC-14 -----------------------------------------------------------------

test("AC-14: the launcher schedules a 30 minute expiry that closes sockets and exits 0", async () => {
  const harness = launchCli({
    clock: fakeClock(T0),
    port: 0,
    readTarget: async () => postProjection(),
  });
  await harness.printed;
  assert.equal(harness.timer.timers.length, 1);
  const timer = harness.timer.timers[0];
  assert.equal(timer.delay, 30 * 60 * 1000);

  const port = harness.serverRef.value.address().port;
  const socket = net.connect(port, "127.0.0.1");
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const socketClosed = new Promise((resolve) => socket.once("close", resolve));

  timer.callback();
  assert.equal(await harness.promise, 0);
  assert.equal(harness.serverRef.value.listening, false);
  await socketClosed;
  assert.equal(timer.cancelled, true);
});

test("AC-14: an interrupt closes sockets and exits 0", async () => {
  const harness = launchCli({ clock: fakeClock(T0), port: 0 });
  await harness.printed;
  const port = harness.serverRef.value.address().port;
  const socket = net.connect(port, "127.0.0.1");
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const socketClosed = new Promise((resolve) => socket.once("close", resolve));
  harness.signals.emit("SIGINT");
  assert.equal(await harness.promise, 0);
  await socketClosed;
  assert.equal(harness.serverRef.value.listening, false);
  assert.equal(harness.timer.timers[0].cancelled, true);
  assert.equal(harness.signals.count("SIGINT"), 0);
});

test("AC-14: no request at or after expiry dispatches even if the timer is delayed", async () => {
  const clock = fakeClock(T0);
  const harness = launchCli({ clock, port: 0 });
  await harness.printed;
  const port = harness.serverRef.value.address().port;
  const code = codeFromTerminal(harness.terminal);
  const pairing = await pair(port, code);
  assert.equal(pairing.status, 204);
  const cookie = cookieHeaderFrom(pairing);
  assert.equal(harness.readCalls.length, 1, "startup read only so far");

  clock.set(T0 + SESSION_TTL_MS - 1);
  const before = await request(port, {
    path: "/session",
    headers: sessionHeaders(cookie),
  });
  assert.equal(before.status, 200);
  assert.equal(harness.readCalls.length, 2);

  clock.set(T0 + SESSION_TTL_MS);
  const atExpiry = await request(port, {
    path: "/session",
    headers: sessionHeaders(cookie),
  });
  assert.equal(atExpiry.status, 401);
  assert.equal(harness.readCalls.length, 2);

  const decisionAfterExpiry = await request(port, {
    method: "POST",
    path: `/session/${JSON.parse(before.body).launch}/decision`,
    headers: decisionHeaders(cookie),
    body: JSON.stringify({ status: "Approved" }),
  });
  assert.equal(decisionAfterExpiry.status, 401);
  assert.equal(harness.submitCalls.length, 0);

  const pageAfterExpiry = await request(port, { path: "/" });
  assert.equal(pageAfterExpiry.status, 401);

  assert.equal(harness.timer.timers[0].cancelled, false);
  assert.equal(await stopCli(harness), 0);
});

// --- AC-15 -----------------------------------------------------------------

test("AC-15: launch and restart draw independent 128-bit code, cookie and launch values with canonical base64url", async () => {
  const draws = [];
  const randomBytes = (size) => {
    const bytes = nodeRandomBytes(size);
    draws.push({ size, bytes, value: bytes.toString("base64url") });
    return bytes;
  };

  const firstRun = launchCli({ randomBytes, port: 0 });
  await firstRun.printed;
  const firstPort = firstRun.serverRef.value.address().port;
  assert.equal(draws.length, 3);
  for (const draw of draws) {
    assert.equal(draw.size, 16);
    assert.equal(draw.bytes.length, 16);
    assert.match(draw.value, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(Buffer.from(draw.value, "base64url").toString("base64url"), draw.value);
  }
  const firstCode = codeFromTerminal(firstRun.terminal);
  assert.equal(firstCode, draws[0].value);
  const firstPair = await pair(firstPort, firstCode);
  assert.equal(firstPair.status, 204);
  const firstCookie = cookieValueFrom(firstPair);
  assert.equal(firstCookie, draws[1].value);
  const firstSession = await request(firstPort, {
    path: "/session",
    headers: sessionHeaders(cookieHeaderFrom(firstPair)),
  });
  assert.equal(firstSession.status, 200);
  assert.equal(JSON.parse(firstSession.body).launch, draws[2].value);
  assert.equal(new Set(draws.map((draw) => draw.value)).size, 3);
  assert.equal(await stopCli(firstRun), 0);

  const restart = launchCli({ randomBytes, port: 0 });
  await restart.printed;
  const restartPort = restart.serverRef.value.address().port;
  assert.equal(draws.length, 6);
  const secondDraws = draws.slice(3);
  for (const draw of secondDraws) {
    assert.equal(draw.size, 16);
    assert.match(draw.value, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(
      Buffer.from(draw.value, "base64url").toString("base64url"),
      draw.value,
    );
  }
  const secondCode = codeFromTerminal(restart.terminal);
  assert.equal(secondCode, secondDraws[0].value);
  const secondPair = await pair(restartPort, secondCode);
  assert.equal(secondPair.status, 204);
  assert.equal(cookieValueFrom(secondPair), secondDraws[1].value);
  const secondSession = await request(restartPort, {
    path: "/session",
    headers: sessionHeaders(cookieHeaderFrom(secondPair)),
  });
  assert.equal(secondSession.status, 200);
  assert.equal(JSON.parse(secondSession.body).launch, secondDraws[2].value);
  const allValues = draws.map((draw) => draw.value);
  assert.equal(new Set(allValues).size, 6);
  assert.equal(await stopCli(restart), 0);
});

test("AC-15: no secrets appear in failure output or upstream headers", async () => {
  // Failure output after secrets were drawn never discloses them.
  const drawn = [];
  const randomBytes = (size) => {
    const bytes = nodeRandomBytes(size);
    drawn.push(bytes.toString("base64url"));
    return bytes;
  };
  const failing = launchCli({
    randomBytes,
    listen: async () => {
      throw new Error("bind failed SECRET");
    },
  });
  assert.equal(await failing.promise, 1);
  assert.equal(drawn.length, 3);
  for (const value of drawn) {
    assert.equal(failing.stderr.text().includes(value), false);
    assert.equal(failing.stdout.text().includes(value), false);
  }
  assert.equal(failing.terminal.secrets.length, 0);

  // Upstream decision requests carry only the fixed API URL and content type.
  const upstreamCalls = [];
  const transport = (url, init) => {
    upstreamCalls.push({ url, init });
    const view = {
      topicId: TOPIC,
      kind: "Post",
      history: [
        {
          revision: {
            id: REV,
            topicId: TOPIC,
            snapshotId: "44444444-4444-4444-8444-444444444444",
            kind: "Post",
            version: 2,
            text: "Saved review text.",
          },
          needsReview: false,
          editorial: { status: "Approved" },
        },
      ],
      choices: [],
    };
    return Promise.resolve(
      new Response(JSON.stringify({ ret: 0, data: view }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  const submitDecision = createSubmitter({ transport });
  const listener = await startPaired({
    submitDecision: (target, body) => submitDecision(target, body),
  });
  try {
    const response = await request(listener.port, {
      method: "POST",
      path: `/session/${listener.state.launch}/decision`,
      headers: decisionHeaders(listener.cookie),
      body: JSON.stringify({ status: "Approved" }),
    });
    assert.equal(response.status, 200);
    assert.equal(upstreamCalls.length, 1);
    const call = upstreamCalls[0];
    assert.equal(call.url, "http://127.0.0.1:8080/topics/" + TOPIC + "/outputs/Post/decisions");
    assert.deepEqual(Object.keys(call.init.headers), ["content-type"]);
    assert.equal(call.init.headers["content-type"], "application/json");
    assert.equal(call.init.redirect, "manual");
    const serialized = JSON.stringify(call);
    for (const secret of [
      listener.state.code,
      listener.state.cookie,
      listener.state.launch,
    ]) {
      assert.equal(serialized.includes(secret), false, secret);
    }
    assert.deepEqual(JSON.parse(call.init.body), {
      revisionId: REV,
      status: "Approved",
    });
  } finally {
    await listener.close();
  }
});

test("AC-15: the production listener binds loopback defaults without reserving port 8090", () => {
  assert.equal(REVIEW_HOST, "127.0.0.1");
  assert.equal(REVIEW_PORT, 8090);
  assert.equal(SESSION_TTL_MS, 30 * 60 * 1000);
  assert.equal(COOKIE_NAME, "__Host-veyra-review");
  assert.equal(MAX_BODY_BYTES, 16 * 1024);
  assert.equal(typeof timingSafeEqual, "function");
});

// --- projection whitelist --------------------------------------------------

test("pickProjection strips undocumented fields and rejects mismatched identities", () => {
  const post = pickProjection(
    postTarget(),
    postProjection({ private: "SECRET", choices: ["SECRET"] }),
  );
  assert.deepEqual(Object.keys(post).sort(), [
    "blockedBy",
    "canDecide",
    "editorial",
    "kind",
    "revisionId",
    "text",
    "topicId",
    "version",
  ]);
  assert.equal(JSON.stringify(post).includes("SECRET"), false);

  const video = pickProjection(cutTarget(), {
    ...cutProjection({
      decision: {
        status: "Changes requested",
        note: "Hold",
        positionMs: 12340,
        extra: "SECRET",
      },
      canDecide: false,
    }),
    text: "SECRET script copy",
    extra: "SECRET",
  });
  assert.deepEqual(video.decision, {
    status: "Changes requested",
    note: "Hold",
    positionMs: 12340,
  });
  assert.equal("text" in video, false);
  assert.equal(JSON.stringify(video).includes("SECRET"), false);

  assert.equal(pickProjection(postTarget(), postProjection({ topicId: OTHER_TOPIC })), null);
  assert.equal(pickProjection(postTarget(), cutProjection()), null);
  assert.equal(pickProjection(cutTarget(), cutProjection({ jobId: OTHER_JOB })), null);
  assert.equal(pickProjection(postTarget(), null), null);
  // Contradictory eligibility flags fail closed.
  assert.equal(pickProjection(postTarget(), postProjection({ canDecide: false })), null);
  assert.equal(
    pickProjection(postTarget(), postProjection({ blockedBy: "evidence", canDecide: true })),
    null,
  );
  assert.equal(
    pickProjection(cutTarget(), cutProjection({ decision: { status: "Approved" } })),
    null,
  );
  assert.equal(
    pickProjection(cutTarget(), cutProjection({ scriptStatus: "Draft", canDecide: false })),
    null,
  );
  assert.equal(
    pickProjection(cutTarget(), cutProjection({ scriptStatus: "Approved", blockedBy: "script", canDecide: false })),
    null,
  );
});
