// US-005 — review and decide on a phone through the private review listener.
// Every scenario drives the real listener behind an isolated HTTPS origin:
// Playwright intercepts requests to that origin and forwards them to the
// ephemeral loopback port with the same host, origin, cookie and fetch
// metadata the browser would send. The synthetic API answers like the fixed
// one, so no provider, tunnel or real credentials are needed.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chromium } from "playwright";

import {
  COOKIE_NAME,
  SESSION_TTL_MS,
  createReviewServer,
  listenOn,
} from "../review/server.mjs";

const TOPIC = "11111111-1111-4111-8111-111111111111";
const REV = "22222222-2222-4222-8222-222222222222";
const JOB = "33333333-3333-4333-8333-333333333333";
const OTHER_REV = "22222222-2222-4222-8222-222222222223";
const SNAPSHOT = "44444444-4444-4444-8444-444444444444";
const OTHER_LAUNCH = "BBBBBBBBBBBBBBBBBBBBBB";

const ORIGIN = "https://review.example.test/";
const ORIGIN_HEADER = "https://review.example.test";
const HOST = "review.example.test";
const API = "http://127.0.0.1:8080";

// A 14-second VP9 MP4 so playback, seeking and buffering are real in the
// browser without shipping private or generated media.
const MP4_BASE64 = `
AAAAHGZ0eXBpc29tAAACAGlzb21pc28ybXA0MQAAA7dtb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAA2sAABAAABAAAAAAAA
AAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAC4XRy
YWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAA2sAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAA
AAAAAAAAAEAAAAAAQAAAAEAAAAAAACRlZHRzAAAAHGVsc3QAAAAAAAAAAQAANrAAAAAAAAEAAAAAAlltZGlhAAAAIG1kaGQAAAAA
AAAAAAAAAAAAAEAAAAOAAFXEAAAAAAAtaGRscgAAAAAAAAAAdmlkZQAAAAAAAAAAAAAAAFZpZGVvSGFuZGxlcgAAAAIEbWluZgAA
ABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAABxHN0YmwAAACoc3RzZAAAAAAA
AAABAAAAmHZwMDkAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAQABAAEgAAABIAAAAAAAAAAEYTGF2YzYyLjI4LjEwMSBsaWJ2cHgt
dnA5AAAAAAAAAAAY//8AAAAUdnBjQwEAAAAACoICAgIAAAAAAApmaWVsAQAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAAu
4AAAAAAAAAAYc3R0cwAAAAAAAAABAAAAHAAAIAAAAABIc3RzcwAAAAAAAAAOAAAAAQAAAAMAAAAFAAAABwAAAAkAAAALAAAADQAA
AA8AAAARAAAAEwAAABUAAAAXAAAAGQAAABsAAAAcc3RzYwAAAAAAAAABAAAAAQAAABwAAAABAAAAhHN0c3oAAAAAAAAAAAAAABwA
AAAfAAAADwAAAB8AAAAPAAAAHwAAAA8AAAAfAAAADwAAAB8AAAAPAAAAHwAAAA8AAAAfAAAADwAAAB8AAAAPAAAAHwAAAA8AAAAf
AAAADwAAAB8AAAAPAAAAHwAAAA8AAAAfAAAADwAAAB8AAAAPAAAAFHN0Y28AAAAAAAAAAQAAA+MAAABidWR0YQAAAFptZXRhAAAA
AAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAC1pbHN0AAAAJal0b28AAAAdZGF0YQAAAAEAAAAATGF2ZjYyLjEy
LjEwMQAAAAhmcmVlAAACjG1kYXSCSYNCAAPwA/YAOCQcGEIAADBgAABnP///Wa8RO7MAhgBAkpwASUAAAyAAAFRwgkmDQgAD8AP2
ADgkHBhCAAAwYAAAZz///1mvETuzAIYAQJKcAErAAAMgAABUcIJJg0IAA/AD9gA4JBwYQgAAMGAAAGc///9ZrxE7swCGAECSnABJ
wAADIAAAVHCCSYNCAAPwA/YAOCQcGEIAADBgAABnP///Wa8RO7MAhgBAkpwASKAAAyAAAFRwgkmDQgAD8AP2ADgkHBhCAAAwYAAA
Zz///1mvETuzAIYAQJKcAEeAAAMgAABUcIJJg0IAA/AD9gA4JBwYQgAAMGAAAGc///9ZrxE7swCGAECSnABG4AADIAAAVHCCSYNC
AAPwA/YAOCQcGEIAADBgAABnP///Wa8RO7MAhgBAkpwARkAAAyAAAFRwgkmDQgAD8AP2ADgkHBhCAAAwYAAAZz///1mvETuzAIYA
QJKcAEXAAAMgAABUcIJJg0IAA/AD9gA4JBwYQgAAMGAAAGc///9ZrxE7swCGAECSnABFQAADIAAAVHCCSYNCAAPwA/YAOCQcGEIA
ADBgAABnP///Wa8RO7MAhgBAkpwAROAAAyAAAFRwgkmDQgAD8AP2ADgkHBhCAAAwYAAAZz///1mvETuzAIYAQJKcAERgAAMgAABU
cIJJg0IAA/AD9gA4JBwYQgAAMGAAAGc///9ZrxE7swCGAECSnABEAAADIAAAVHCCSYNCAAPwA/YAOCQcGEAAADBgAABnP///WvcE
7swAhgBAkpwAQ6AAAyAAAFRwgkmDQgAD8AP2ADgkHBg6AAAwYAAAZz///14GQTuzAIYAQJKcAENAAAMgAABUcA==
`;
const MP4_FIXTURE = Buffer.from(MP4_BASE64.replace(/\s+/g, ""), "base64");
const WEBVTT = "WEBVTT\n\n00:00:00.000 --> 00:00:14.000\nSaved cut cue.\n";
const CAPTIONS_BYTES = Buffer.from(WEBVTT, "utf8");

const postTarget = () => ({ kind: "Post", topicId: TOPIC, revisionId: REV });
const cutTarget = () => ({
  kind: "Video",
  topicId: TOPIC,
  revisionId: REV,
  jobId: JOB,
});

// --- browser lifecycle -----------------------------------------------------

let browser;

async function launchBrowser() {
  try {
    return await chromium.launch();
  } catch (error) {
    if (!String(error?.message ?? "").includes("Executable doesn't exist")) {
      throw error;
    }
    return await chromium.launch({ channel: "chrome" });
  }
}

before(async () => {
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
});

// --- synthetic fixed API ---------------------------------------------------

function streamOf(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
      controller.close();
    },
  });
}

function answer(status, headers, bodyBuffer) {
  const buffer = bodyBuffer === undefined ? Buffer.alloc(0) : Buffer.from(bodyBuffer);
  return {
    status,
    headers: new Headers(headers),
    body: streamOf(buffer.length ? [buffer] : []),
    text: async () => buffer.toString("utf8"),
  };
}

function jsonAnswer(status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  return answer(
    status,
    {
      "content-type": "application/json; charset=utf-8",
      "content-length": String(body.length),
    },
    body,
  );
}

const jsonError = (status) => jsonAnswer(status, { ret: -status, data: null });
const envelope = (data) => ({ ret: 0, data });

function planRange(header, length) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (match === null) return { kind: "full" };
  const [, first, last] = match;
  if (first === "" && last === "") return { kind: "full" };
  if (first === "") {
    const suffix = Number(last);
    if (!Number.isSafeInteger(suffix)) return { kind: "full" };
    if (suffix === 0 || length === 0) return { kind: "unsatisfiable" };
    return {
      kind: "partial",
      start: Math.max(0, length - suffix),
      end: length - 1,
    };
  }
  const start = Number(first);
  if (!Number.isSafeInteger(start)) return { kind: "unsatisfiable" };
  if (start >= length) return { kind: "unsatisfiable" };
  if (last === "") return { kind: "partial", start, end: length - 1 };
  const end = Number(last);
  if (!Number.isSafeInteger(end)) {
    return { kind: "partial", start, end: length - 1 };
  }
  if (end < start) return { kind: "full" };
  return { kind: "partial", start, end: Math.min(end, length - 1) };
}

function videoResponse(range) {
  const base = { "content-type": "video/mp4", "accept-ranges": "bytes" };
  if (range === undefined || range === null) {
    return answer(
      200,
      { ...base, "content-length": String(MP4_FIXTURE.length) },
      MP4_FIXTURE,
    );
  }
  const plan = planRange(range, MP4_FIXTURE.length);
  if (plan.kind === "unsatisfiable") {
    const body = Buffer.from(
      JSON.stringify({ ret: -416, error: "Range Not Satisfiable" }),
      "utf8",
    );
    return answer(
      416,
      {
        "content-type": "application/json; charset=utf-8",
        "accept-ranges": "bytes",
        "content-range": `bytes */${MP4_FIXTURE.length}`,
        "content-length": String(body.length),
      },
      body,
    );
  }
  if (plan.kind === "full") {
    return answer(
      200,
      { ...base, "content-length": String(MP4_FIXTURE.length) },
      MP4_FIXTURE,
    );
  }
  const slice = MP4_FIXTURE.subarray(plan.start, plan.end + 1);
  return answer(
    206,
    {
      ...base,
      "content-length": String(slice.length),
      "content-range": `bytes ${plan.start}-${plan.end}/${MP4_FIXTURE.length}`,
    },
    slice,
  );
}

function postRevisionData(state) {
  const head = {
    revision: {
      id: REV,
      topicId: TOPIC,
      kind: "Post",
      snapshotId: SNAPSHOT,
      version: state.version,
      text: state.text,
    },
    briefVersion: 1,
    needsReview: state.blockedBy === "evidence",
  };
  if (state.editorial !== undefined) head.editorial = state.editorial;
  return { topicId: TOPIC, kind: "Post", history: [head], choices: [] };
}

function videoRevisionData(state) {
  const head = {
    revision: {
      id: REV,
      topicId: TOPIC,
      kind: "Video",
      snapshotId: SNAPSHOT,
      version: state.version,
      text: "Saved video script.",
    },
    briefVersion: 1,
    needsReview: state.blockedBy === "evidence",
  };
  if (state.scriptStatus === "Approved") {
    head.editorial = { status: "Approved" };
  } else if (state.scriptStatus === "Changes requested") {
    head.editorial = { status: "Changes requested", note: "Script changes" };
  } else if (state.scriptStatus !== "Draft") {
    head.editorial = { status: state.scriptStatus };
  }
  return { topicId: TOPIC, kind: "Video", history: [head], choices: [] };
}

function cutReviewData(state) {
  const decision = state.decision;
  return {
    topicId: TOPIC,
    revisionId: REV,
    jobId: JOB,
    decision:
      decision === null
        ? null
        : decision.status === "Approved"
          ? { status: "Approved" }
          : {
              status: "Changes requested",
              note: decision.note,
              positionMs: decision.positionMs,
            },
    canDecide: state.blockedBy === null && decision === null,
    canExport:
      state.blockedBy === null &&
      decision !== null &&
      decision.status === "Approved",
    blockedBy: state.blockedBy,
  };
}

function createApi(options = {}) {
  const captions = options.burned
    ? Buffer.from(WEBVTT.replace("00:00:00.000", "veyra-burned-1\n00:00:00.000"))
    : CAPTIONS_BYTES;
  const kind = options.kind ?? "Post";
  const state = {
    kind,
    version: options.version ?? (kind === "Post" ? 2 : 3),
    text: options.text ?? "Saved review text.",
    editorial:
      kind === "Post"
        ? (options.editorial ?? { status: "In review" })
        : undefined,
    scriptStatus: options.scriptStatus ?? "Approved",
    blockedBy: options.blockedBy ?? null,
    decision: options.decision ?? null,
    failReads: 0,
    failReadStatus: 500,
    failWrites: 0,
    failVideoStatus: 0,
    failCaptionsStatus: 0,
    writeAttempts: [],
    writes: [],
    mediaCalls: [],
    reads: [],
  };

  let videoGate = null;
  let videoGatePromise = null;

  function holdNextVideo() {
    videoGatePromise = new Promise((resolve) => {
      videoGate = { resolve, active: true };
    });
    return () => {
      if (videoGate) {
        videoGate.active = false;
        videoGate.resolve();
        videoGate = null;
      }
    };
  }

  function consumeReadFailure() {
    if (state.failReads > 0) {
      state.failReads -= 1;
      return true;
    }
    return false;
  }

  const revisionsBase = `/topics/${TOPIC}/outputs`;
  const videoReviewPath = `/topics/${TOPIC}/outputs/Video/revisions/${REV}/previews/${JOB}/review`;
  const mediaBase = `/topics/${TOPIC}/outputs/Video/revisions/${REV}/previews/${JOB}/`;

  const transport = async (url, init = {}) => {
    const parsed = new URL(url);
    const path = parsed.pathname;
    const method = init.method ?? "GET";
    const headers = init.headers ?? {};

    if (method === "GET" && path === `${revisionsBase}/Post/revisions`) {
      state.reads.push({ url, method });
      if (consumeReadFailure()) return jsonError(state.failReadStatus);
      return jsonAnswer(200, envelope(postRevisionData(state)));
    }
    if (method === "GET" && path === `${revisionsBase}/Video/revisions`) {
      state.reads.push({ url, method });
      if (consumeReadFailure()) return jsonError(state.failReadStatus);
      return jsonAnswer(200, envelope(videoRevisionData(state)));
    }
    if (method === "POST" && path === `${revisionsBase}/Post/decisions`) {
      const body = JSON.parse(init.body ?? "{}");
      state.writeAttempts.push({ kind: "Post", body });
      if (state.failWrites) return jsonError(state.failWrites);
      if (body.revisionId !== REV) return jsonError(400);
      if (body.status === "Approved") {
        state.editorial = { status: "Approved" };
      } else if (body.status === "Changes requested") {
        state.editorial = { status: "Changes requested", note: body.note };
      } else {
        return jsonError(400);
      }
      state.writes.push(body);
      return jsonAnswer(201, envelope(postRevisionData(state)));
    }
    if (method === "GET" && path === videoReviewPath) {
      state.reads.push({ url, method });
      if (consumeReadFailure()) return jsonError(state.failReadStatus);
      return jsonAnswer(200, envelope(cutReviewData(state)));
    }
    if (method === "POST" && path === videoReviewPath) {
      const body = JSON.parse(init.body ?? "{}");
      state.writeAttempts.push({ kind: "Video", body });
      if (state.failWrites) return jsonError(state.failWrites);
      if (body.status === "Approved") {
        state.decision = { status: "Approved" };
      } else if (body.status === "Changes requested") {
        state.decision = {
          status: "Changes requested",
          note: body.note,
          positionMs: body.positionMs,
        };
      } else {
        return jsonError(400);
      }
      state.writes.push(body);
      return jsonAnswer(201, envelope(cutReviewData(state)));
    }
    if (method === "GET" && path.startsWith(mediaBase)) {
      const mediaKind = path.slice(mediaBase.length);
      if (mediaKind !== "video" && mediaKind !== "captions") {
        return jsonError(404);
      }
      const range = headers.range ?? headers.Range;
      state.mediaCalls.push({ url, kind: mediaKind, range });
      if (mediaKind === "captions") {
        if (state.failCaptionsStatus) return jsonError(state.failCaptionsStatus);
        return answer(
          200,
          {
            "content-type": "text/vtt; charset=utf-8",
            "content-length": String(captions.length),
          },
          captions,
        );
      }
      if (state.failVideoStatus) return jsonError(state.failVideoStatus);
      if (videoGate && videoGate.active) {
        const current = videoGatePromise;
        videoGate.active = false;
        await current;
      }
      return videoResponse(range);
    }
    return jsonError(404);
  };

  return {
    transport,
    state,
    origState: state,
    holdNextVideo,
  };
}

// --- HTTPS origin proxy to the ephemeral listener --------------------------

function forwardToListener(port, { method, path, headers, body }) {
  return new Promise((resolve, reject) => {
    const out = {};
    for (const [name, value] of Object.entries(headers)) {
      if (value === undefined || value === null) continue;
      const lower = name.toLowerCase();
      if (lower === "host" || lower === "connection") continue;
      out[name] = value;
    }
    out.host = HOST;
    const payload = body ?? null;
    if (payload) out["content-length"] = String(payload.length);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: out,
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function createProxy(port) {
  const proxy = {
    log: [],
    intercept: null,
    async handle(route) {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      const rawHeaders = await request.allHeaders();
      const headers = { ...rawHeaders };
      const bodyBuffer = request.postDataBuffer();
      const entry = {
        method,
        path: url.pathname + url.search,
        url: request.url(),
        headers,
        body: bodyBuffer ? bodyBuffer.toString("utf8") : null,
        status: null,
      };
      proxy.log.push(entry);

      const forward = () =>
        forwardToListener(port, {
          method,
          path: url.pathname + url.search,
          headers,
          body: bodyBuffer,
        });

      const fulfill = async (res) => {
        entry.status = res.status;
        const outHeaders = {};
        for (const [name, value] of Object.entries(res.headers)) {
          const lower = name.toLowerCase();
          if (
            lower === "connection" ||
            lower === "keep-alive" ||
            lower === "transfer-encoding" ||
            lower === "date" ||
            lower === "content-length"
          ) {
            continue;
          }
          outHeaders[name] = Array.isArray(value)
            ? value.join("\n")
            : String(value);
        }
        if (res.body && res.body.length) {
          outHeaders["content-length"] = String(res.body.length);
        }
        await route.fulfill({
          status: res.status,
          headers: outHeaders,
          body: res.body && res.body.length ? res.body : undefined,
        });
      };

      try {
        if (proxy.intercept) {
          const handled = await proxy.intercept({
            entry,
            route,
            forward,
            fulfill,
          });
          if (handled === true) return;
        }
        const res = await forward();
        await fulfill(res);
      } catch {
        try {
          await route.abort("failed");
        } catch {
          // A route already closed cannot be aborted again.
        }
      }
    },
  };
  return proxy;
}

// --- harness ---------------------------------------------------------------

function createClock() {
  const base = Date.now();
  let offset = 0;
  return {
    base,
    now: () => base + offset,
    advance(ms) {
      offset += ms;
    },
  };
}

async function rawRequest(port, { method = "GET", path = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(body, "utf8");
    const outHeaders = { host: HOST, ...headers };
    if (payload) outHeaders["content-length"] = String(payload.length);
    const req = http.request(
      { host: "127.0.0.1", port, method, path, headers: outHeaders, agent: false },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function assertPrivacyHeaders(headers) {
  assert.equal(headers["cache-control"], "no-store");
  assert.equal(headers["cross-origin-resource-policy"], "same-origin");
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.equal(headers["x-frame-options"], "DENY");
  const csp = headers["content-security-policy"];
  assert.equal(typeof csp, "string");
  assert.ok(csp.includes("default-src 'self'"), csp);
  assert.ok(csp.includes("frame-ancestors 'none'"), csp);
  assert.ok(csp.includes("base-uri 'none'"), csp);
  assert.ok(csp.includes("object-src 'none'"), csp);
  assert.equal(headers["access-control-allow-origin"], undefined);
}

async function openPhone({
  target = postTarget(),
  api,
  viewport = { width: 390, height: 800 },
  clock = createClock(),
} = {}) {
  const fixedApi = api ?? createApi({ kind: target.kind });
  const instance = createReviewServer({
    target,
    origin: ORIGIN,
    clock,
    transport: fixedApi.transport,
    timeoutMs: 5000,
  });
  await listenOn(instance.server, 0, "127.0.0.1");
  const port = instance.server.address().port;
  const context = await browser.newContext({
    viewport,
    ignoreHTTPSErrors: true,
  });
  await context.addInitScript(() => {
    window.__veyraTestClock = { offset: 0 };
    const realNow = Date.now.bind(Date);
    Date.now = () => realNow() + window.__veyraTestClock.offset;
  });
  const proxy = createProxy(port);
  await context.route(
    (url) => url.origin === ORIGIN_HEADER,
    (route) => proxy.handle(route),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  try {
    await page.goto(`${ORIGIN_HEADER}/`, { waitUntil: "load" });
    assert.equal(
      await page.locator('[data-view="pairing"]').count(),
      1,
      "the phone pairing shell should be served at /",
    );
  } catch (error) {
    await context.close();
    await instance.close();
    throw error;
  }
  return {
    instance,
    port,
    context,
    page,
    proxy,
    api: fixedApi,
    clock,
    target,
    pageErrors,
    launch: instance.state.launch,
    code: instance.state.code,
    async close() {
      await context.close();
      await instance.close();
    },
  };
}

async function pairPhone(ctx) {
  const { page } = ctx;
  await page.getByLabel("Pairing code").fill(ctx.code);
  await page.getByRole("button", { name: "Pair", exact: true }).click();
  await page.locator('[data-view="session"]').waitFor({ state: "visible" });
  await page.locator('[data-role="target"]').waitFor({ state: "visible" });
}

async function openPaired(options) {
  const ctx = await openPhone(options);
  try {
    await pairPhone(ctx);
  } catch (error) {
    await ctx.close();
    throw error;
  }
  return ctx;
}

async function waitForMediaReady(ctx) {
  await ctx.page.locator('[data-role="player"][data-state="ready"]').waitFor();
}

async function waitForPairingMessage(ctx) {
  await ctx.page.locator('[data-view="pairing"]').waitFor({ state: "visible" });
}

async function waitUntil(predicate, timeoutMs = 4000, label = "condition") {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const decisionPosts = (proxy) =>
  proxy.log.filter(
    (entry) =>
      entry.method === "POST" && /\/session\/[^/]+\/decision$/.test(entry.path),
  );

const sessionGets = (proxy) =>
  proxy.log.filter(
    (entry) => entry.method === "GET" && entry.path === "/session",
  );

async function advanceBrowserClock(ctx, ms) {
  await ctx.page.evaluate((value) => {
    window.__veyraTestClock.offset += value;
  }, ms);
}

async function advanceBothClocks(ctx, ms) {
  ctx.clock.advance(ms);
  await advanceBrowserClock(ctx, ms);
}

async function setVideoTime(ctx, seconds) {
  await ctx.page.evaluate((value) => {
    const video = document.querySelector('[data-role="video"]');
    if (!video) throw new Error("no video");
    if (Math.abs(video.currentTime - value) < 0.001 && !video.seeking) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        video.removeEventListener("seeked", done);
        resolve();
      };
      video.addEventListener("seeked", done);
      video.currentTime = value;
      setTimeout(done, 1500);
    });
  }, seconds);
}

const videoState = (page) =>
  page.locator('[data-role="video"]').evaluate((video) => ({
    paused: video.paused,
    currentTime: video.currentTime,
    readyState: video.readyState,
    muted: video.muted,
    autoplay: video.autoplay,
    src: video.getAttribute("src"),
    trackSrc: video.querySelector("track")?.getAttribute("src") ?? null,
    buffered: Array.from({ length: video.buffered.length }, (_, index) => ({
      start: video.buffered.start(index),
      end: video.buffered.end(index),
    })),
  }));

async function clearPrivateDom(ctx) {
  const { page } = ctx;
  const video = await videoState(page);
  assert.equal(video.paused, true, "playback should be stopped");
  assert.equal(video.src, null, "the video source should be cleared");
  assert.equal(video.trackSrc, null, "the captions source should be cleared");
  const text = await page.evaluate(() => document.body.textContent ?? "");
  for (const secret of [TOPIC, REV, JOB, "Saved review text.", "Script: Approved"]) {
    assert.equal(
      text.includes(secret),
      false,
      `private content ${secret} should be cleared`,
    );
  }
  assert.equal(await page.getByLabel("Explain the changes needed").inputValue(), "");
  assert.equal(await page.locator('[data-role="confirm"]').isVisible(), false);
  assert.equal(await page.locator('[data-view="session"]').isVisible(), false);
  assert.equal(await page.locator('[data-view="pairing"]').isVisible(), true);
}

// --- AC-1 ------------------------------------------------------------------

test("AC-1: opening / in a fresh browser shows only pairing", async () => {
  const ctx = await openPhone();
  try {
    const { page, proxy } = ctx;
    assert.equal(await page.locator('[data-view="pairing"]').isVisible(), true);
    assert.equal(await page.locator('[data-view="session"]').isVisible(), false);
    assert.equal(await page.getByLabel("Pairing code").isVisible(), true);
    assert.equal(await page.getByRole("button", { name: "Pair" }).isVisible(), true);
    assert.equal(await page.getByRole("button", { name: "Approve" }).isVisible(), false);
    assert.equal(
      await page.getByRole("button", { name: "Request changes" }).isVisible(),
      false,
    );
    assert.equal(sessionGets(proxy).length, 0);
    assert.equal(decisionPosts(proxy).length, 0);
  } finally {
    await ctx.close();
  }
});

test("AC-1: submitting the code posts JSON once and loads /session without persisting the code", async () => {
  const ctx = await openPhone();
  try {
    const { page, proxy, code } = ctx;
    await page.getByLabel("Pairing code").fill(code);
    await page.getByRole("button", { name: "Pair", exact: true }).click();
    await page.locator('[data-role="target"]').waitFor({ state: "visible" });

    const pairPosts = proxy.log.filter(
      (entry) => entry.method === "POST" && entry.path === "/pair",
    );
    assert.equal(pairPosts.length, 1);
    assert.equal(pairPosts[0].status, 204);
    assert.deepEqual(JSON.parse(pairPosts[0].body), { code });
    assert.match(
      String(pairPosts[0].headers["content-type"] ?? ""),
      /^application\/json/,
    );
    const gets = sessionGets(proxy);
    assert.ok(gets.length >= 1, "expected GET /session after pairing");
    assert.ok(
      proxy.log.indexOf(pairPosts[0]) < proxy.log.indexOf(gets[0]),
      "the session should load after the pair response",
    );
    assert.equal(await page.getByLabel("Pairing code").inputValue(), "");
    const exposed = await page.evaluate(() => ({
      local: JSON.stringify(window.localStorage),
      session: JSON.stringify(window.sessionStorage),
      cookie: document.cookie,
      url: window.location.href,
      name: window.name,
      text: document.body.textContent ?? "",
    }));
    for (const [label, value] of Object.entries(exposed)) {
      assert.equal(value.includes(code), false, `${label} must not persist the code`);
    }
    for (const entry of proxy.log) {
      assert.equal(entry.path.includes(code), false, "the code must stay out of URLs");
    }
    assert.equal(
      await page.locator('[data-role="post-text"]').textContent(),
      "Saved review text.",
    );
  } finally {
    await ctx.close();
  }
});

// --- AC-2 ------------------------------------------------------------------

test("AC-2: a 401 from pairing leaves a generic retry state without target data", async () => {
  const ctx = await openPhone();
  try {
    const { page, proxy, code } = ctx;
    await page.getByLabel("Pairing code").fill("wrong-code-value");
    await page.getByRole("button", { name: "Pair", exact: true }).click();
    await page.waitForFunction(() => {
      const status = document.querySelector('[data-role="pair-status"]');
      return status && /code/i.test(status.textContent ?? "");
    });
    const pairPosts = proxy.log.filter(
      (entry) => entry.method === "POST" && entry.path === "/pair",
    );
    assert.equal(pairPosts.length, 1);
    assert.equal(pairPosts[0].status, 401);
    assert.equal(sessionGets(proxy).length, 0);
    assert.equal(await page.locator('[data-view="session"]').isVisible(), false);
    assert.equal(await page.getByLabel("Pairing code").isVisible(), true);
    const body = await page.evaluate(() => document.body.textContent ?? "");
    for (const secret of [TOPIC, REV, "Saved review text.", "In review"]) {
      assert.equal(body.includes(secret), false, secret);
    }
    const status = await page.locator('[data-role="pair-status"]').textContent();
    assert.match(status, /code/i);
    assert.match(status, /try again/i);

    // The same phone can retry with the issued code.
    await page.getByLabel("Pairing code").fill(code);
    await page.getByRole("button", { name: "Pair", exact: true }).click();
    await page.locator('[data-role="target"]').waitFor({ state: "visible" });
    assert.equal(
      await page.locator('[data-role="post-text"]').textContent(),
      "Saved review text.",
    );
  } finally {
    await ctx.close();
  }
});

// --- AC-3 ------------------------------------------------------------------

test("AC-3: long IDs and literal markup fit at 390, 768 and 1440 px and render literally", async () => {
  const longToken = "Z".repeat(240);
  const markup = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';
  const text = `First line\nSecond line ${markup}\nThird ${longToken}\nLast line`;
  const note = `Change <b>this</b> ${"N".repeat(120)}`;
  for (const [width, height] of [
    [390, 800],
    [768, 900],
    [1440, 900],
  ]) {
    const api = createApi({
      kind: "Post",
      text,
      editorial: { status: "Changes requested", note },
    });
    const ctx = await openPaired({
      target: postTarget(),
      api,
      viewport: { width, height },
    });
    try {
      const { page } = ctx;
      const widths = await page.evaluate(() => ({
        viewport: window.innerWidth,
        document: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        main: document.querySelector("main")?.scrollWidth ?? 0,
      }));
      assert.ok(
        widths.document <= widths.viewport,
        `document ${widths.document} > viewport ${widths.viewport} at ${width}`,
      );
      assert.ok(
        widths.body <= widths.viewport,
        `body ${widths.body} > viewport ${widths.viewport} at ${width}`,
      );
      assert.ok(
        widths.main <= widths.viewport,
        `main ${widths.main} > viewport ${widths.viewport} at ${width}`,
      );
      assert.equal(await page.locator('[data-role="post-text"]').textContent(), text);
      assert.equal(
        await page.locator('[data-role="recorded-feedback"]').textContent(),
        `Recorded feedback: ${note}`,
      );
      assert.equal(await page.locator('[data-role="post-text"] img').count(), 0);
      assert.equal(await page.locator('[data-role="post-text"] script').count(), 0);
      assert.equal(await page.locator('[data-role="recorded-feedback"] b').count(), 0);
      assert.equal(await page.evaluate(() => window.__xss), undefined);
      const body = await page.evaluate(() => document.body.textContent ?? "");
      assert.ok(body.includes(markup), "markup text should remain visible literally");
    } finally {
      await ctx.close();
    }
  }
});

// --- AC-4 ------------------------------------------------------------------

test("AC-4: keyboard traversal exposes visible focus and named touch controls with text states", async () => {
  const ctx = await openPaired({
    target: cutTarget(),
    api: createApi({ kind: "Video", blockedBy: "evidence" }),
  });
  try {
    const { page } = ctx;
    await waitForMediaReady(ctx);
    assert.match(
      await page.locator('[data-role="revision"]').textContent(),
      /Revision 3/i,
    );
    assert.equal(
      await page.locator('[data-role="script-status"]').textContent(),
      "Script: Approved",
    );
    assert.equal(
      await page.locator('[data-role="cut-status"]').textContent(),
      "Cut: undecided",
    );
    assert.equal(
      await page.locator('[data-role="blocker"]').textContent(),
      "Blocked by: evidence",
    );

    const seen = [];
    await page.evaluate(() => document.body.focus());
    for (let step = 0; step < 16; step += 1) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const label =
          el.getAttribute("aria-label") ??
          (el.labels && el.labels.length
            ? Array.from(el.labels).map((label) => label.textContent).join(" ")
            : el.textContent ?? "");
        return {
          tag: el.tagName,
          role: el.getAttribute("data-role"),
          name: label.trim(),
          outlineStyle: style.outlineStyle,
          outlineWidth: parseFloat(style.outlineWidth),
          height: Math.round(rect.height),
        };
      });
      if (!info) break;
      const key = `${info.tag}:${info.role}`;
      if (seen.some((entry) => entry.key === key)) break;
      seen.push({ key, ...info });
    }
    assert.ok(seen.length >= 5, `expected a keyboard traversal, saw ${seen.length}`);
    const byRole = new Map(seen.map((entry) => [entry.role, entry]));
    for (const required of [
      "reload",
      "play",
      "mute",
      "captions-toggle",
      "seek",
    ]) {
      assert.ok(byRole.has(required), `expected focusable ${required}`);
    }
    for (const entry of seen) {
      assert.ok(entry.name.length > 0, `${entry.tag} ${entry.role} needs a name`);
      assert.notEqual(
        entry.outlineStyle,
        "none",
        `${entry.role} should show a visible outline`,
      );
      assert.ok(
        entry.outlineWidth >= 2,
        `${entry.role} outline width ${entry.outlineWidth}`,
      );
      assert.ok(
        entry.height >= 44,
        `${entry.role} height ${entry.height} is below 44px`,
      );
    }
  } finally {
    await ctx.close();
  }
});

// --- AC-5 ------------------------------------------------------------------

test("burned captions stay visible in the video without a second text layer", async () => {
  const api = createApi({ kind: "Video", burned: true });
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    await waitForMediaReady(ctx);
    const toggle = ctx.page.locator('[data-role="captions-toggle"]');
    assert.equal(await toggle.isDisabled(), true);
    assert.equal(await ctx.page.locator("track").evaluate((el) => el.track.mode), "hidden");
  } finally {
    await ctx.close();
  }
});

test("AC-5: the Video view requests pinned media and shows inline 9:16 playback before decisions", async () => {
  const api = createApi({ kind: "Video" });
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    const { page, proxy, launch } = ctx;
    await waitForMediaReady(ctx);

    const videoRequests = proxy.log.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.path === `/session/${launch}/video`,
    );
    const captionRequests = proxy.log.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.path === `/session/${launch}/captions`,
    );
    assert.ok(videoRequests.length >= 1, "expected the pinned video request");
    assert.ok(captionRequests.length >= 1, "expected the pinned captions request");
    assert.match(
      String(videoRequests[0].headers.cookie ?? ""),
      new RegExp(`${COOKIE_NAME}=`),
    );
    const urls = api.state.mediaCalls.map((call) => call.url);
    assert.ok(urls.includes(`${API}/topics/${TOPIC}/outputs/Video/revisions/${REV}/previews/${JOB}/video`));
    assert.ok(urls.includes(`${API}/topics/${TOPIC}/outputs/Video/revisions/${REV}/previews/${JOB}/captions`));

    const video = await videoState(page);
    assert.equal(video.autoplay, false);
    assert.equal(video.paused, true);
    assert.equal(video.src, `/session/${launch}/video`);
    assert.equal(video.trackSrc, `/session/${launch}/captions`);
    assert.equal(await page.evaluate(() => document.fullscreenElement), null);

    const geometry = await page.evaluate(() => {
      const player = document.querySelector('[data-role="player"]');
      const decisions = document.querySelector('[data-role="decision-area"]');
      const box = player.getBoundingClientRect();
      return {
        width: box.width,
        height: box.height,
        playerBeforeDecisions:
          Boolean(player.compareDocumentPosition(decisions) & Node.DOCUMENT_POSITION_FOLLOWING),
        videoInside: Boolean(player.querySelector('[data-role="video"]')),
      };
    });
    assert.equal(geometry.videoInside, true);
    assert.equal(geometry.playerBeforeDecisions, true);
    assert.ok(geometry.width > 0 && geometry.height > 0);
    const ratio = geometry.width / geometry.height;
    assert.ok(
      Math.abs(ratio - 9 / 16) < 0.03,
      `expected a 9:16 player, got ${ratio}`,
    );

    const cues = await page.evaluate(() => {
      const track = document.querySelector('[data-role="captions"]');
      const video = document.querySelector('[data-role="video"]');
      return {
        mode: track.track?.mode ?? null,
        cues: track.track?.cues
          ? Array.from(track.track.cues).map((cue) => cue.text)
          : [],
        muted: video.muted,
        seekMax: Number(document.querySelector('[data-role="seek"]').max),
      };
    });
    assert.equal(cues.mode, "showing");
    assert.ok(cues.cues.includes("Saved cut cue."), `cues ${JSON.stringify(cues.cues)}`);
    assert.ok(cues.seekMax >= 13000, `seek max ${cues.seekMax}`);

    // Seek works through the labeled slider.
    await page.locator('[data-role="seek"]').evaluate((el) => {
      el.value = "5000";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.waitForFunction(() => {
      const video = document.querySelector('[data-role="video"]');
      return video && Math.abs(video.currentTime - 5) < 0.05;
    });

    // Mute and captions are named touch controls with pressed state.
    const mute = page.locator('[data-role="mute"]');
    assert.equal(await mute.getAttribute("aria-pressed"), "false");
    await mute.click();
    assert.equal(await mute.getAttribute("aria-pressed"), "true");
    assert.equal((await videoState(page)).muted, true);
    await mute.click();
    assert.equal((await videoState(page)).muted, false);

    const captions = page.locator('[data-role="captions-toggle"]');
    await captions.click();
    assert.equal(await captions.getAttribute("aria-pressed"), "false");
    assert.equal(
      await page.evaluate(
        () => document.querySelector('[data-role="captions"]').track.mode,
      ),
      "disabled",
    );
    await captions.click();
    assert.equal(await captions.getAttribute("aria-pressed"), "true");
  } finally {
    await ctx.close();
  }
});

// --- AC-6 ------------------------------------------------------------------

test("AC-6: Video actions stay disabled until media is loaded", async () => {
  const api = createApi({ kind: "Video" });
  const release = api.holdNextVideo();
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    const { page } = ctx;
    assert.equal(
      await page.locator('[data-role="player"]').getAttribute("data-state"),
      "loading",
    );
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
    assert.equal(
      await page.locator('[data-role="request-changes"]').isDisabled(),
      true,
    );
    release();
    await waitForMediaReady(ctx);
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), false);
    assert.equal(
      await page.locator('[data-role="request-changes"]').isDisabled(),
      false,
    );
  } finally {
    release();
    await ctx.close();
  }
});

test("AC-6: Video actions stay disabled on playback failure and on a blocked review", async () => {
  const failedApi = createApi({ kind: "Video" });
  failedApi.state.failVideoStatus = 500;
  const failed = await openPaired({ target: cutTarget(), api: failedApi });
  try {
    const { page } = failed;
    await page.locator('[data-role="player"][data-state="failed"]').waitFor();
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
    assert.equal(
      await page.locator('[data-role="request-changes"]').isDisabled(),
      true,
    );
    const status = await page.locator('[data-role="media-status"]').textContent();
    assert.match(status, /playback failed/i);
    const body = await page.evaluate(() => document.body.textContent ?? "");
    assert.equal(body.includes("upstream socket"), false);
  } finally {
    await failed.close();
  }

  const blockedApi = createApi({ kind: "Video", blockedBy: "inputs" });
  const blocked = await openPaired({ target: cutTarget(), api: blockedApi });
  try {
    const { page } = blocked;
    await waitForMediaReady(blocked);
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
    assert.equal(
      await page.locator('[data-role="request-changes"]').isDisabled(),
      true,
    );
    assert.equal(
      await page.locator('[data-role="blocker"]').textContent(),
      "Blocked by: inputs",
    );
  } finally {
    await blocked.close();
  }
});

test("AC-6: a failed playback recovers on an explicit same-target Reload and keeps unsent feedback", async () => {
  const api = createApi({ kind: "Video" });
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    const { page } = ctx;
    await waitForMediaReady(ctx);
    await page.locator('[data-role="request-changes"]').click();
    await page.getByLabel("Explain the changes needed").fill("Keep the pause");
    await page.evaluate(() => {
      const video = document.querySelector('[data-role="video"]');
      video.src = "/session/missing/video";
    });
    await page.locator('[data-role="player"][data-state="failed"]').waitFor();
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
    assert.equal(
      await page.locator('[data-role="request-changes"]').isDisabled(),
      true,
    );
    const videoCallsBefore = api.state.mediaCalls.filter(
      (call) => call.kind === "video",
    ).length;

    await page.locator('[data-role="reload"]').click();
    await waitForMediaReady(ctx);
    const videoCallsAfter = api.state.mediaCalls.filter(
      (call) => call.kind === "video",
    ).length;
    assert.ok(
      videoCallsAfter > videoCallsBefore,
      "Reload should retry the failed media for the same launch",
    );
    assert.equal(
      await page.getByLabel("Explain the changes needed").inputValue(),
      "Keep the pause",
    );
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), false);
    assert.equal(
      await page.locator('[data-role="request-changes"]').isDisabled(),
      false,
    );
    assert.equal(
      await page.locator('[data-role="media-status"]').textContent(),
      "Video ready.",
    );
  } finally {
    await ctx.close();
  }
});

test("AC-6: a captions failure disables Video decisions until an explicit same-target Reload", async () => {
  const api = createApi({ kind: "Video" });
  api.state.failCaptionsStatus = 500;
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    const { page } = ctx;
    await page.locator('[data-role="player"][data-state="failed"]').waitFor();
    const status = await page.locator('[data-role="media-status"]').textContent();
    assert.match(status, /captions failed/i);
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
    assert.equal(
      await page.locator('[data-role="request-changes"]').isDisabled(),
      true,
    );
    assert.equal(
      await page.locator('[data-role="decision-area"]').getAttribute("data-eligible"),
      "false",
    );
    await page.waitForFunction(() => {
      const video = document.querySelector('[data-role="video"]');
      return video && video.readyState >= 2;
    });
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
    const captionsBefore = api.state.mediaCalls.filter(
      (call) => call.kind === "captions",
    ).length;

    api.state.failCaptionsStatus = 0;
    await page.locator('[data-role="reload"]').click();
    await waitForMediaReady(ctx);
    const captionsAfter = api.state.mediaCalls.filter(
      (call) => call.kind === "captions",
    ).length;
    assert.ok(captionsAfter > captionsBefore, "Reload should retry the captions");
    assert.equal(
      await page.locator('[data-role="media-status"]').textContent(),
      "Video ready.",
    );
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), false);
    assert.equal(
      await page.locator('[data-role="request-changes"]').isDisabled(),
      false,
    );
    const cues = await page.evaluate(() => {
      const track = document.querySelector('[data-role="captions"]');
      return Array.from(track.track?.cues ?? []).map((cue) => cue.text);
    });
    assert.ok(cues.includes("Saved cut cue."), `cues ${JSON.stringify(cues)}`);
  } finally {
    await ctx.close();
  }
});

// --- AC-7 ------------------------------------------------------------------

test("AC-7: opening feedback at 12.340 seconds pauses playback and recapture updates the submitted milliseconds", async () => {
  const api = createApi({ kind: "Video" });
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    const { page, proxy } = ctx;
    await waitForMediaReady(ctx);
    await setVideoTime(ctx, 12.34);
    const before = await page.evaluate(() => {
      const video = document.querySelector('[data-role="video"]');
      const button = document.querySelector('[data-role="request-changes"]');
      video.muted = true;
      const playing = video.play();
      if (playing && typeof playing.catch === "function") playing.catch(() => {});
      const wasPlaying = !video.paused;
      button.click();
      // Playback is real, so it may advance a few milliseconds between
      // play() and the click. The position it paused at is the one that
      // must be captured.
      return {
        wasPlaying,
        nowPaused: video.paused,
        pausedMs: Math.floor(video.currentTime * 1000),
      };
    });
    assert.equal(before.wasPlaying, true, "playback should have been running");
    assert.equal(before.nowPaused, true, "opening feedback should pause playback");
    assert.ok(
      before.pausedMs >= 12340 && before.pausedMs < 12840,
      `paused at ${before.pausedMs} ms, at or just after 12.340 seconds`,
    );
    const capturedText = `00:12.${String(before.pausedMs - 12000).padStart(3, "0")}`;
    assert.equal(
      await page.locator('[data-role="captured-position"]').textContent(),
      capturedText,
    );
    assert.equal(await page.locator('[data-role="note"]').isVisible(), true);
    assert.equal(decisionPosts(proxy).length, 0);

    // A seek before recapture leaves the frozen value alone.
    await setVideoTime(ctx, 3.5019);
    assert.equal(
      await page.locator('[data-role="captured-position"]').textContent(),
      capturedText,
    );
    await page.locator('[data-role="recapture"]').click();
    assert.equal(
      await page.locator('[data-role="captured-position"]').textContent(),
      "00:03.501",
    );
    await page.locator('[data-role="note"]').fill("Cut to the next line");
    await page.locator('[data-role="confirm-submit"]').click();
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision" })
      .waitFor();

    const posts = decisionPosts(proxy);
    assert.equal(posts.length, 1);
    assert.deepEqual(JSON.parse(posts[0].body), {
      status: "Changes requested",
      note: "Cut to the next line",
      positionMs: 3501,
    });
    assert.equal(api.state.writeAttempts.length, 1);
    assert.equal(api.state.writeAttempts[0].body.positionMs, 3501);
  } finally {
    await ctx.close();
  }
});

// --- AC-8 ------------------------------------------------------------------

test("AC-8: Post confirmation names the target and Cancel sends nothing", async () => {
  const ctx = await openPaired();
  try {
    const { page, proxy } = ctx;
    await page.locator('[data-role="approve"]').click();
    const confirmation = page.locator('[data-role="confirm"]');
    assert.equal(await confirmation.isVisible(), true);
    const target = await page.locator('[data-role="confirm-target"]').textContent();
    assert.ok(target.includes("Post revision 2"), target);
    assert.ok(target.includes(TOPIC), target);
    assert.ok(target.includes(REV), target);
    assert.equal(decisionPosts(proxy).length, 0);

    await page.locator('[data-role="cancel"]').click();
    assert.equal(await confirmation.isVisible(), false);
    assert.equal(decisionPosts(proxy).length, 0);
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), false);
    assert.equal(
      await page.locator('[data-role="editorial"]').textContent(),
      "Editorial: In review",
    );
  } finally {
    await ctx.close();
  }
});

test("AC-8: Video confirmation names the cut and double confirmation sends one matching decision", async () => {
  const api = createApi({ kind: "Video" });
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    const { page, proxy, launch } = ctx;
    await waitForMediaReady(ctx);
    await page.locator('[data-role="request-changes"]').click();
    const target = await page.locator('[data-role="confirm-target"]').textContent();
    assert.ok(target.includes("Video revision 3"), target);
    assert.ok(target.includes(JOB), target);
    assert.ok(target.includes(TOPIC), target);
    assert.ok(target.includes(REV), target);
    await page.locator('[data-role="note"]').fill("Keep the pause");
    await page.locator('[data-role="cancel"]').click();
    assert.equal(await page.locator('[data-role="confirm"]').isVisible(), false);
    assert.equal(decisionPosts(proxy).length, 0);

    await page.locator('[data-role="approve"]').click();
    const approveTarget = await page
      .locator('[data-role="confirm-target"]')
      .textContent();
    assert.ok(approveTarget.includes(JOB), approveTarget);
    await page.locator('[data-role="confirm-submit"]').evaluate((button) => {
      button.click();
      button.click();
    });
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision" })
      .waitFor();

    const posts = decisionPosts(proxy);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].path, `/session/${launch}/decision`);
    assert.deepEqual(JSON.parse(posts[0].body), { status: "Approved" });
    assert.equal(api.state.writeAttempts.length, 1);
  } finally {
    await ctx.close();
  }
});

// --- AC-9 ------------------------------------------------------------------

async function openFeedback(page) {
  await page.locator('[data-role="request-changes"]').click();
  await page.locator('[data-role="note"]').waitFor({ state: "visible" });
}

test("AC-9: Post change requests enforce note rules and approval sends only status", async () => {
  const ctx = await openPaired();
  try {
    const { page, proxy, api } = ctx;
    const field = page.getByLabel("Explain the changes needed");

    await openFeedback(page);
    for (const bad of ["   ", "\n\t ", "a".repeat(501), ` ${"a".repeat(500)}`]) {
      await field.fill(bad);
      await page.locator('[data-role="confirm-submit"]').click();
      assert.match(
        await page.locator('[data-role="confirm-error"]').textContent(),
        /note/i,
      );
      assert.equal(decisionPosts(proxy).length, 0);
      assert.equal(api.state.writeAttempts.length, 0);
    }

    const astral = "\u{1F600}".repeat(500);
    await field.fill(astral);
    await page.locator('[data-role="confirm-submit"]').click();
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision" })
      .waitFor();
    const posts = decisionPosts(proxy);
    assert.equal(posts.length, 1);
    const body = JSON.parse(posts[0].body);
    assert.deepEqual(Object.keys(body).sort(), ["note", "status"]);
    assert.equal(body.status, "Changes requested");
    assert.equal(body.note, astral);
    assert.equal(api.state.writeAttempts.length, 1);
  } finally {
    await ctx.close();
  }

  const trimmed = await openPaired();
  try {
    await openFeedback(trimmed.page);
    await trimmed.page
      .getByLabel("Explain the changes needed")
      .fill("  trimmed note  ");
    await trimmed.page.locator('[data-role="confirm-submit"]').click();
    await trimmed.page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision" })
      .waitFor();
    const posts = decisionPosts(trimmed.proxy);
    assert.equal(posts.length, 1);
    assert.deepEqual(JSON.parse(posts[0].body), {
      status: "Changes requested",
      note: "trimmed note",
    });
  } finally {
    await trimmed.close();
  }

  const approval = await openPaired();
  try {
    await approval.page.locator('[data-role="approve"]').click();
    await approval.page.locator('[data-role="confirm-submit"]').click();
    await approval.page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision" })
      .waitFor();
    const approvalPosts = decisionPosts(approval.proxy);
    assert.equal(approvalPosts.length, 1);
    assert.deepEqual(JSON.parse(approvalPosts[0].body), { status: "Approved" });
  } finally {
    await approval.close();
  }
});

test("AC-9: cut change requests count trimmed notes and send a timestamp only for cuts", async () => {
  const api = createApi({ kind: "Video" });
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    const { page, proxy } = ctx;
    await waitForMediaReady(ctx);
    const field = page.getByLabel("Explain the changes needed");
    await openFeedback(page);

    for (const bad of ["   ", "b".repeat(501), "bad\u0000note"]) {
      await field.fill(bad);
      await page.locator('[data-role="confirm-submit"]').click();
      assert.match(
        await page.locator('[data-role="confirm-error"]').textContent(),
        /note/i,
      );
      assert.equal(decisionPosts(proxy).length, 0);
    }

    const trimmed = "c".repeat(500);
    await field.fill(`  ${trimmed}  `);
    await page.locator('[data-role="confirm-submit"]').click();
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision" })
      .waitFor();
    const posts = decisionPosts(proxy);
    assert.equal(posts.length, 1);
    const body = JSON.parse(posts[0].body);
    assert.deepEqual(Object.keys(body).sort(), ["note", "positionMs", "status"]);
    assert.equal(body.status, "Changes requested");
    assert.equal(body.note, trimmed);
    assert.equal(Number.isInteger(body.positionMs), true);
    assert.equal(api.state.writeAttempts.length, 1);

    const approvalApi = createApi({ kind: "Video" });
    const approval = await openPaired({ target: cutTarget(), api: approvalApi });
    try {
      await waitForMediaReady(approval);
      await approval.page.locator('[data-role="approve"]').click();
      await approval.page.locator('[data-role="confirm-submit"]').click();
      await approval.page
        .locator('[data-role="decision-outcome"]')
        .filter({ hasText: "Recorded decision" })
        .waitFor();
      const approvalPosts = decisionPosts(approval.proxy);
      assert.equal(approvalPosts.length, 1);
      assert.deepEqual(JSON.parse(approvalPosts[0].body), { status: "Approved" });
      assert.equal(approvalApi.state.writeAttempts.length, 1);
    } finally {
      await approval.close();
    }
  } finally {
    await ctx.close();
  }
});

// --- AC-10 -----------------------------------------------------------------

test("AC-10: matching cut acknowledgement displays read-only feedback and seeks to its position", async () => {
  const api = createApi({ kind: "Video" });
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    const { page } = ctx;
    await waitForMediaReady(ctx);
    await setVideoTime(ctx, 12.34);
    await openFeedback(page);
    // Move playback away while feedback is frozen; confirmation must seek back.
    await setVideoTime(ctx, 1);
    await page.getByLabel("Explain the changes needed").fill(
      "Hold the title card <script>window.__note=1</script>",
    );
    await page.locator('[data-role="confirm-submit"]').click();
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision: Changes requested" })
      .waitFor();

    const outcome = await page.locator('[data-role="decision-outcome"]').textContent();
    assert.ok(outcome.includes("00:12.340"), outcome);
    assert.equal(
      await page.locator('[data-role="cut-status"]').textContent(),
      "Cut: Changes requested at 00:12.340",
    );
    const feedback = await page.locator('[data-role="recorded-feedback"]').textContent();
    assert.ok(feedback.includes("00:12.340"), feedback);
    assert.ok(
      feedback.includes("Hold the title card <script>window.__note=1</script>"),
      feedback,
    );
    assert.equal(await page.locator('[data-role="recorded-feedback"] script').count(), 0);
    assert.equal(await page.evaluate(() => window.__note), undefined);
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
    assert.equal(
      await page.locator('[data-role="request-changes"]').isDisabled(),
      true,
    );
    assert.equal(
      await page.locator('[data-role="decision-area"]').getAttribute("data-readonly"),
      "true",
    );
    await page.waitForFunction(() => {
      const video = document.querySelector('[data-role="video"]');
      return video && Math.abs(video.currentTime - 12.34) < 0.05;
    });
  } finally {
    await ctx.close();
  }
});

test("AC-10: matching Post approval displays the final read-only state", async () => {
  const ctx = await openPaired();
  try {
    const { page } = ctx;
    await page.locator('[data-role="approve"]').click();
    await page.locator('[data-role="confirm-submit"]').click();
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision: Approved" })
      .waitFor();
    assert.equal(
      await page.locator('[data-role="editorial"]').textContent(),
      "Editorial: Approved",
    );
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
    assert.equal(
      await page.locator('[data-role="decision-area"]').getAttribute("data-readonly"),
      "true",
    );
    assert.equal(await page.locator('[data-role="confirm"]').isVisible(), false);
  } finally {
    await ctx.close();
  }
});

// --- AC-11 -----------------------------------------------------------------

async function waitForRecovery(ctx) {
  const { page } = ctx;
  await page.waitForFunction(() => {
    const status = document.querySelector('[data-role="decision-status"]');
    return status && /reload/i.test(status.textContent ?? "");
  });
  assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
  assert.equal(
    await page.locator('[data-role="request-changes"]').isDisabled(),
    true,
  );
  assert.equal(
    await page.locator('[data-role="confirm-submit"]').isDisabled(),
    true,
  );
  assert.equal(await page.locator('[data-role="reload"]').isEnabled(), true);
}

test("AC-11: a conflict disables submissions until a successful same-target Reload without replay", async () => {
  const ctx = await openPaired();
  try {
    const { page, proxy, api } = ctx;
    api.state.failWrites = 409;
    await page.locator('[data-role="approve"]').click();
    await page.locator('[data-role="confirm-submit"]').click();
    await waitForRecovery(ctx);
    await page.waitForTimeout(150);
    assert.equal(decisionPosts(proxy).length, 1);
    assert.equal(api.state.writeAttempts.length, 1);
    assert.equal(
      await page.locator('[data-role="decision-outcome"]').textContent(),
      "",
    );

    api.state.failWrites = 0;
    const reloadsBefore = sessionGets(proxy).length;
    await page.locator('[data-role="reload"]').click();
    await page.waitForFunction(() => {
      const approve = document.querySelector('[data-role="approve"]');
      return approve && !approve.disabled;
    });
    assert.ok(sessionGets(proxy).length > reloadsBefore);
    assert.equal(decisionPosts(proxy).length, 1);
    assert.equal(api.state.writeAttempts.length, 1);

    // The reloaded confirmation may be submitted again only by an explicit click.
    await page.locator('[data-role="confirm-submit"]').click();
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision: Approved" })
      .waitFor();
    assert.equal(api.state.writeAttempts.length, 2);
  } finally {
    await ctx.close();
  }
});

test("AC-11: an offline failure disables submissions until a successful same-target Reload", async () => {
  const api = createApi({ kind: "Video" });
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    const { page, proxy } = ctx;
    await waitForMediaReady(ctx);
    let abortNext = true;
    proxy.intercept = async ({ entry, route }) => {
      if (
        abortNext &&
        entry.method === "POST" &&
        entry.path.endsWith("/decision")
      ) {
        abortNext = false;
        await route.abort("internetdisconnected");
        return true;
      }
      return false;
    };
    await ctx.context.setOffline(true);
    await page.locator('[data-role="approve"]').click();
    await page.locator('[data-role="confirm-submit"]').click();
    await waitForRecovery(ctx);
    assert.equal(api.state.writeAttempts.length, 0);

    await ctx.context.setOffline(false);
    proxy.intercept = null;
    await page.locator('[data-role="reload"]').click();
    await page.waitForFunction(() => {
      const approve = document.querySelector('[data-role="approve"]');
      return approve && !approve.disabled;
    });
    assert.equal(api.state.writeAttempts.length, 0);
    assert.equal(decisionPosts(proxy).filter((entry) => entry.status === 200).length, 0);

    await page.locator('[data-role="confirm-submit"]').click();
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision: Approved" })
      .waitFor();
    assert.equal(api.state.writeAttempts.length, 1);
  } finally {
    await ctx.close();
  }
});

test("AC-11: an uncertain write disables submissions until a successful same-target Reload", async () => {
  const ctx = await openPaired();
  try {
    const { page, proxy, api } = ctx;
    api.state.failWrites = 500;
    await page.locator('[data-role="approve"]').click();
    await page.locator('[data-role="confirm-submit"]').click();
    await waitForRecovery(ctx);
    await page.waitForTimeout(150);
    assert.equal(decisionPosts(proxy).length, 1);
    assert.equal(decisionPosts(proxy)[0].status, 503);
    assert.equal(api.state.writeAttempts.length, 1);
    assert.equal(
      await page.locator('[data-role="decision-outcome"]').textContent(),
      "",
    );

    api.state.failWrites = 0;
    await page.locator('[data-role="reload"]').click();
    await page.waitForFunction(() => {
      const approve = document.querySelector('[data-role="approve"]');
      return approve && !approve.disabled;
    });
    assert.equal(decisionPosts(proxy).length, 1);
    assert.equal(api.state.writeAttempts.length, 1);
    await page.locator('[data-role="confirm-submit"]').click();
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision: Approved" })
      .waitFor();
    assert.equal(api.state.writeAttempts.length, 2);
  } finally {
    await ctx.close();
  }
});

test("AC-11: a mismatched acknowledgement disables submissions until a successful same-target Reload", async () => {
  const ctx = await openPaired();
  try {
    const { page, proxy, api } = ctx;
    let rewriteNext = true;
    proxy.intercept = async ({ entry, forward, fulfill }) => {
      if (
        rewriteNext &&
        entry.method === "POST" &&
        entry.path.endsWith("/decision")
      ) {
        rewriteNext = false;
        const res = await forward();
        const payload = JSON.parse(res.body.toString("utf8"));
        payload.target.editorial = {
          status: "Changes requested",
          note: "A decision nobody submitted",
        };
        payload.target.canDecide = false;
        const body = Buffer.from(JSON.stringify(payload), "utf8");
        await fulfill({
          status: res.status,
          headers: { ...res.headers, "content-type": "application/json; charset=utf-8" },
          body,
        });
        return true;
      }
      return false;
    };
    await page.locator('[data-role="approve"]').click();
    await page.locator('[data-role="confirm-submit"]').click();
    await waitForRecovery(ctx);
    assert.equal(
      await page.locator('[data-role="decision-outcome"]').textContent(),
      "",
    );
    assert.equal(api.state.writeAttempts.length, 1);

    // Reload shows the real recorded approval, still read-only and with no retry.
    proxy.intercept = null;
    await page.locator('[data-role="reload"]').click();
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision: Approved" })
      .waitFor();
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
    assert.equal(api.state.writeAttempts.length, 1);
  } finally {
    await ctx.close();
  }
});

// --- AC-12 -----------------------------------------------------------------

test("AC-12: a failed reload retains same-target unsent feedback", async () => {
  const ctx = await openPaired();
  try {
    const { page, proxy, api } = ctx;
    await openFeedback(page);
    const field = page.getByLabel("Explain the changes needed");
    await field.fill("Please tighten the intro");
    api.state.failWrites = 503;
    await page.locator('[data-role="confirm-submit"]').click();
    await waitForRecovery(ctx);
    api.state.failWrites = 0;

    api.state.failReads = 1;
    await page.locator('[data-role="reload"]').click();
    await page.waitForFunction(() => {
      const status = document.querySelector('[data-role="session-status"]');
      return status && /could not/i.test(status.textContent ?? "");
    });
    assert.equal(await page.locator('[data-role="reload"]').isEnabled(), true);
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
    assert.equal(await field.inputValue(), "Please tighten the intro");
    assert.equal(api.state.writeAttempts.length, 1);
    assert.equal(
      await page.locator('[data-role="post-text"]').textContent(),
      "Saved review text.",
    );

    // A successful same-target reload unlocks and keeps the unsent feedback.
    await page.locator('[data-role="reload"]').click();
    await page.waitForFunction(() => {
      const confirm = document.querySelector('[data-role="confirm-submit"]');
      return confirm && !confirm.disabled;
    });
    await page.waitForFunction(() => {
      const approve = document.querySelector('[data-role="approve"]');
      return approve && !approve.disabled;
    });
    assert.equal(await field.inputValue(), "Please tighten the intro");
    assert.equal(api.state.writeAttempts.length, 1);
    assert.equal(decisionPosts(proxy).length, 1);

    await page.locator('[data-role="confirm-submit"]').click();
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision: Changes requested" })
      .waitFor();
    assert.equal(api.state.writeAttempts.length, 2);
    const feedback = await page.locator('[data-role="recorded-feedback"]').textContent();
    assert.ok(feedback.includes("Please tighten the intro"), feedback);
  } finally {
    await ctx.close();
  }
});

for (const variant of ["launch", "target"]) {
  test(`AC-12: a different ${variant} clears feedback and refuses replacement work`, async () => {
    const ctx = await openPaired();
    try {
      const { page, proxy, launch } = ctx;
      await openFeedback(page);
      const field = page.getByLabel("Explain the changes needed");
      await field.fill("Do not carry this over");
      let rewrite = true;
      proxy.intercept = async ({ entry, forward, fulfill }) => {
        if (
          rewrite &&
          entry.method === "GET" &&
          entry.path === "/session"
        ) {
          rewrite = false;
          const res = await forward();
          const payload = JSON.parse(res.body.toString("utf8"));
          if (variant === "launch") {
            payload.launch = OTHER_LAUNCH;
          } else {
            payload.target.revisionId = OTHER_REV;
            payload.target.text = "Replacement review copy";
            payload.target.editorial = { status: "In review" };
            payload.target.canDecide = true;
          }
          const body = Buffer.from(JSON.stringify(payload), "utf8");
          await fulfill({
            status: res.status,
            headers: {
              ...res.headers,
              "content-type": "application/json; charset=utf-8",
            },
            body,
          });
          return true;
        }
        return false;
      };
      await page.locator('[data-role="reload"]').click();
      await waitForPairingMessage(ctx);
      assert.equal(await page.locator('[data-view="session"]').isVisible(), false);
      assert.equal(await page.getByLabel("Explain the changes needed").inputValue(), "");
      const body = await page.evaluate(() => document.body.textContent ?? "");
      assert.equal(body.includes("Replacement review copy"), false);
      assert.equal(body.includes("Saved review text."), false);
      assert.equal(body.includes("Do not carry this over"), false);
      assert.equal(proxy.log.filter((entry) => entry.status === 200 && entry.path.startsWith(`/session/${launch}/decision`)).length, 0);
    } finally {
      await ctx.close();
    }
  });
}

// --- AC-13 -----------------------------------------------------------------

test("AC-13: a stale reload response cannot restore eligibility or overwrite the current decision", async () => {
  const ctx = await openPaired();
  try {
    const { page, proxy, api } = ctx;
    let held = null;
    let holdNext = true;
    proxy.intercept = async ({ entry, forward, fulfill }) => {
      if (
        holdNext &&
        entry.method === "GET" &&
        entry.path === "/session"
      ) {
        holdNext = false;
        const res = await forward();
        held = { res, fulfill };
        return true;
      }
      return false;
    };
    await page.locator('[data-role="reload"]').click();
    await waitUntil(() => held !== null, 4000, "the held reload response");

    api.state.editorial = { status: "Approved" };
    proxy.intercept = null;
    await page.locator('[data-role="reload"]').click();
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision: Approved" })
      .waitFor();
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);

    // The older eligible projection now arrives late.
    await held.fulfill(held.res);
    await page.waitForTimeout(200);
    assert.equal(
      await page.locator('[data-role="decision-outcome"]').textContent(),
      "Recorded decision: Approved",
    );
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
    assert.equal(
      await page.locator('[data-role="decision-area"]').getAttribute("data-readonly"),
      "true",
    );
  } finally {
    await ctx.close();
  }
});

test("AC-13: a stale decision response after reload cannot overwrite the current decision", async () => {
  const ctx = await openPaired();
  try {
    const { page, proxy, api } = ctx;
    let heldDecision = null;
    let holdNext = true;
    proxy.intercept = async ({ entry, forward, fulfill }) => {
      if (
        holdNext &&
        entry.method === "POST" &&
        entry.path.endsWith("/decision")
      ) {
        holdNext = false;
        heldDecision = { forward, fulfill };
        return true;
      }
      return false;
    };
    await page.locator('[data-role="approve"]').click();
    await page.locator('[data-role="confirm-submit"]').click();
    await waitUntil(() => heldDecision !== null, 4000, "the held decision request");

    api.state.editorial = { status: "Changes requested", note: "Desktop change" };
    proxy.intercept = null;
    await page.locator('[data-role="reload"]').click();
    await page
      .locator('[data-role="decision-outcome"]')
      .filter({ hasText: "Recorded decision: Changes requested" })
      .waitFor();
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);

    // The older approval finally completes upstream must not overwrite it.
    const res = await heldDecision.forward();
    await heldDecision.fulfill(res);
    await page.waitForTimeout(200);
    const outcome = await page.locator('[data-role="decision-outcome"]').textContent();
    assert.ok(outcome.includes("Changes requested"), outcome);
    const feedback = await page.locator('[data-role="recorded-feedback"]').textContent();
    assert.ok(feedback.includes("Desktop change"), feedback);
    assert.equal(await page.locator('[data-role="approve"]').isDisabled(), true);
  } finally {
    await ctx.close();
  }
});

// --- AC-14 -----------------------------------------------------------------

test("AC-14: an observed 401 clears private content, feedback and media and stops playback", async () => {
  const api = createApi({ kind: "Video" });
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    const { page, proxy, clock } = ctx;
    await waitForMediaReady(ctx);
    await openFeedback(page);
    await page
      .getByLabel("Explain the changes needed")
      .fill("Unsent feedback");
    const play = await page.evaluate(() => {
      const video = document.querySelector('[data-role="video"]');
      video.muted = true;
      const playing = video.play();
      if (playing && typeof playing.catch === "function") playing.catch(() => {});
      return !video.paused;
    });
    assert.equal(play, true, "playback should be running before expiry");

    clock.advance(SESSION_TTL_MS);
    await page.locator('[data-role="reload"]').click();
    await waitForPairingMessage(ctx);
    assert.equal(sessionGets(proxy).some((entry) => entry.status === 401), true);
    await clearPrivateDom(ctx);
    assert.equal(decisionPosts(proxy).length, 0);
    const status = await page.locator('[data-role="pair-status"]').textContent();
    assert.ok(status.trim().length > 0);
    assert.match(status, /ended|invalid|again/i);
  } finally {
    await ctx.close();
  }
});

test("AC-14: the session deadline on page restoration clears everything and stops playback", async () => {
  const api = createApi({ kind: "Video" });
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    const { page, proxy } = ctx;
    await waitForMediaReady(ctx);
    await openFeedback(page);
    await page
      .getByLabel("Explain the changes needed")
      .fill("Pending feedback");
    const playing = await page.evaluate(() => {
      const video = document.querySelector('[data-role="video"]');
      video.muted = true;
      const attempt = video.play();
      if (attempt && typeof attempt.catch === "function") attempt.catch(() => {});
      return !video.paused;
    });
    assert.equal(playing, true);

    const sessionReadsBefore = sessionGets(proxy).length;
    await advanceBrowserClock(ctx, SESSION_TTL_MS + 1000);
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await waitForPairingMessage(ctx);
    await clearPrivateDom(ctx);
    assert.equal(
      sessionGets(proxy).length,
      sessionReadsBefore,
      "expiry should be observed without another session read",
    );
    assert.equal(api.state.writeAttempts.length, 0);
  } finally {
    await ctx.close();
  }
});

test("AC-14: a 401 from a decision clears the session", async () => {
  const ctx = await openPaired();
  try {
    const { page, proxy, clock } = ctx;
    await page.locator('[data-role="approve"]').click();
    clock.advance(SESSION_TTL_MS);
    await page.locator('[data-role="confirm-submit"]').click();
    await waitForPairingMessage(ctx);
    assert.equal(
      decisionPosts(proxy).some((entry) => entry.status === 401),
      true,
    );
    assert.equal(await page.locator('[data-role="post-text"]').textContent(), "");
    assert.equal(await page.locator('[data-view="session"]').isVisible(), false);
  } finally {
    await ctx.close();
  }
});

// --- AC-15 -----------------------------------------------------------------

test("AC-15: time offline beyond expiry prevents further decisions even with buffered playback", async () => {
  const api = createApi({ kind: "Video" });
  const ctx = await openPaired({ target: cutTarget(), api });
  try {
    const { page, proxy } = ctx;
    await waitForMediaReady(ctx);
    const buffered = await videoState(page);
    assert.ok(buffered.readyState >= 2, `readyState ${buffered.readyState}`);
    assert.ok(
      buffered.buffered.length > 0,
      "the browser should have buffered media before going offline",
    );
    await ctx.context.setOffline(true);
    await advanceBothClocks(ctx, SESSION_TTL_MS + 1000);
    const postsBefore = decisionPosts(proxy).length;

    await page.locator('[data-role="approve"]').click();
    await waitForPairingMessage(ctx);
    await clearPrivateDom(ctx);
    assert.equal(decisionPosts(proxy).length, postsBefore);
    assert.equal(api.state.writeAttempts.length, 0);
    const status = await page.locator('[data-role="pair-status"]').textContent();
    assert.match(status, /ended|expired|again/i);
  } finally {
    await cancelOfflineAndClose(ctx);
  }
});

async function cancelOfflineAndClose(ctx) {
  try {
    await ctx.context.setOffline(false);
  } catch {
    // Context teardown tolerates an already-closed offline setting.
  }
  await ctx.close();
}

// --- fixed assets ----------------------------------------------------------

test("assets: the phone shell and fixed assets are served with privacy headers and GET only", async () => {
  const api = createApi({ kind: "Post" });
  const instance = createReviewServer({
    target: postTarget(),
    origin: ORIGIN,
    clock: createClock(),
    transport: api.transport,
    timeoutMs: 5000,
  });
  await listenOn(instance.server, 0, "127.0.0.1");
  const port = instance.server.address().port;
  try {
    for (const [path, type] of [
      ["/", /^text\/html/],
      ["/phone.mjs", /^text\/javascript/],
      ["/phone.css", /^text\/css/],
    ]) {
      const response = await rawRequest(port, { path });
      assert.equal(response.status, 200, path);
      assert.match(response.headers["content-type"], type, path);
      assertPrivacyHeaders(response.headers);
      const body = response.body.toString("utf8");
      assert.ok(body.length > 0, path);
      for (const secret of [TOPIC, REV, JOB, instance.state.code, instance.state.cookie, instance.state.launch]) {
        assert.equal(body.includes(secret), false, `${path} leaks ${secret}`);
      }
    }
    for (const path of ["/phone.json", "/phone", "/phone.mjs/extra", "/PHONE.CSS"]) {
      const missing = await rawRequest(port, { path });
      assert.equal(missing.status, 404, path);
      assertPrivacyHeaders(missing.headers);
    }
    const postMjs = await rawRequest(port, {
      method: "POST",
      path: "/phone.mjs",
      headers: { origin: ORIGIN_HEADER, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(postMjs.status, 404);
  } finally {
    await instance.close();
  }
});
