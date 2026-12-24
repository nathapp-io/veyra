/**
 * Private preview routes over HTTP: Fastify injection with the store calls
 * spied through TopicsService for the shapes each route validates and
 * delegates, the boundary fixtures for decoded and wire limits, and the real
 * memory store for one full queue -> claim -> input -> renew -> finish -> play
 * round trip. Every fixture is synthetic.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";
import { EXAMPLE_LINES } from "./narration-store-cases.mjs";
import {
  artifactPair,
  paddedMp4,
  paddedVtt,
  syntheticMp4,
  syntheticVtt,
  MAX_CAPTION_BYTES,
} from "./preview-lease-cases.mjs";
import { PNG, mediaOf, previewSeed, queueBody } from "./preview-store-cases.mjs";

/** The largest MP4 a preview may store, decoded: 64 MiB. */
const MAX_MP4_BYTES = 64 * 1024 * 1024;

/** The 90 MiB wire limit scoped to the finish route. */
const FINISH_WIRE_LIMIT = 90 * 1024 * 1024;

const T = "11111111-1111-4111-8111-111111111111";
const R = "22222222-2222-4222-8222-222222222222";
const J = "33333333-3333-4333-8333-333333333333";
const Q = "44444444-4444-4444-8444-444444444444";
const L = "55555555-5555-4555-8555-555555555555";
/** Five distinct canonical visual ids, Hook through Takeaway. */
const V = [
  "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
];
/** The assigned WAV asset and five distinct narration takes. */
const W = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const TAKES = [
  "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a",
  "1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b",
  "2c2c2c2c-2c2c-4c2c-8c2c-2c2c2c2c2c2c",
  "3d3d3d3d-3d3d-4d3d-8d3d-3d3d3d3d3d3d",
  "4e4e4e4e-4e4e-4e4e-8e4e-4e4e4e4e4e4e",
];
/** A canonical lowercase UUID whose uppercase form is a different string. */
const H = "abcdef01-2345-4678-8abc-def012345678";
const H_UPPER = H.toUpperCase();

/** P: one saved Video revision's private preview routes. */
const P = `/topics/${T}/outputs/Video/revisions/${R}/previews`;

const job = {
  id: J,
  topicId: T,
  revisionId: R,
  visuals: V,
  soundtrack: { kind: "wav", assetId: W },
  state: "queued",
  error: null,
};

const previewView = {
  visuals: V,
  visualMimes: ["image/png", "image/jpeg", "video/mp4", "image/png", "image/jpeg"],
  audioId: W,
  selected: [null, null, null, null, null],
  latest: job,
  lastReady: null,
};

const board = {
  style: "Color",
  scenes: [
    ["Hook", 4],
    ["Setup", 4],
    ["Change", 4],
    ["Result", 4],
    ["Takeaway", 4],
  ].map(([beat, seconds]) => ({
    seconds,
    line: EXAMPLE_LINES[beat],
    caption: `${beat} caption`,
    note: `${beat} note`,
  })),
};

const claim = {
  version: 1,
  id: J,
  topicId: T,
  revisionId: R,
  lease: L,
  board,
  visuals: V,
  soundtrack: { kind: "wav", assetId: W },
  inputs: [{ source: "media", id: V[0], mime: "image/png", bytes: 8 }],
};

const finishedReady = { ...job, state: "ready", error: null };
const finishedFailed = { ...job, state: "failed", error: "duration" };

const videoBytes = Buffer.from("synthetic-mp4-bytes");
const captionBytes = Buffer.from(syntheticVtt(), "utf8");
const inputBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from("demo", "latin1")]);

/**
 * One app on the memory store whose preview calls are recorded before the
 * store answers with the example fixtures, so every assertion compares the
 * exact arguments a route passed with the envelope it returned.
 */
async function harness() {
  delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  await app.init();
  const store = app.get(TOPIC_STORE);
  const calls = [];
  const defaults = {
    readPreview: async () => previewView,
    queuePreview: async () => job,
    claimPreview: async () => claim,
    readPreviewInput: async () => inputBytes,
    renewPreview: async () => true,
    finishPreview: async () => finishedReady,
    readPreviewMedia: async (_topicId, _revisionId, _jobId, kind) =>
      kind === "video" ? videoBytes : captionBytes,
  };
  for (const name of Object.keys(defaults)) {
    store[name] = (...args) => {
      calls.push([name, ...args]);
      return defaults[name](...args);
    };
  }
  const inject = (method, url, payload, headers = {}) =>
    app.getHttpAdapter().getInstance().inject({
      method,
      url,
      ...(payload === undefined
        ? {}
        : { payload: typeof payload === "string" ? payload : JSON.stringify(payload) }),
      headers: { "content-type": "application/json", ...headers },
    });
  return { app, store, calls, inject };
}

/** A valid queue body naming the example visuals, with a chosen soundtrack. */
function queue(requestId, soundtrack = { kind: "wav", assetId: W }) {
  return { requestId, visuals: [...V], soundtrack };
}

test("US-004 AC-1: GET P invokes readPreview with T and R and returns the public view", async () => {
  const h = await harness();
  try {
    const r = await h.inject("GET", P);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["content-type"].startsWith("application/json"), true);
    assert.deepEqual(r.json(), { ret: 0, data: previewView });
    assert.deepEqual(h.calls, [["readPreview", T, R]]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-2: POST P invokes queuePreview with T, R and the exact validated request once", async () => {
  const h = await harness();
  try {
    const wav = queue(Q, { kind: "wav", assetId: W });
    let r = await h.inject("POST", P, wav);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: job });
    assert.deepEqual(h.calls, [["queuePreview", T, R, wav]]);

    h.calls.length = 0;
    const silent = queue(Q, { kind: "silent" });
    r = await h.inject("POST", P, silent);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: job });
    assert.deepEqual(h.calls, [["queuePreview", T, R, silent]]);

    h.calls.length = 0;
    const simple = {
      requestId: Q,
      visuals: [null, null, null, null, null],
      soundtrack: { kind: "narration", takeIds: [...TAKES] },
    };
    r = await h.inject("POST", P, simple);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: job });
    assert.deepEqual(h.calls, [["queuePreview", T, R, simple]]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-3: POST /preview-jobs/claim with {} calls claimPreview once and returns its nullable result", async () => {
  const h = await harness();
  try {
    let r = await h.inject("POST", "/preview-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: claim });
    assert.deepEqual(h.calls, [["claimPreview"]]);

    h.calls.length = 0;
    h.store.claimPreview = async () => {
      h.calls.push(["claimPreview"]);
      return null;
    };
    r = await h.inject("POST", "/preview-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: null });
    assert.deepEqual(h.calls, [["claimPreview"]]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-4: POST /preview-jobs/J/inputs/N calls readPreviewInput with J, L and numeric N and returns binary input", async () => {
  const h = await harness();
  try {
    const r = await h.inject("POST", `/preview-jobs/${J}/inputs/0`, { lease: L });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["content-type"], "application/octet-stream");
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.rawPayload.equals(inputBytes), true);
    assert.deepEqual(h.calls, [["readPreviewInput", J, L, 0]]);
    assert.equal(typeof h.calls[0][3], "number", "N must reach the store as a number");

    h.calls.length = 0;
    const second = await h.inject("POST", `/preview-jobs/${J}/inputs/12`, { lease: L });
    assert.equal(second.statusCode, 200, second.body);
    assert.deepEqual(h.calls, [["readPreviewInput", J, L, 12]]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-5: POST /preview-jobs/J/renew calls renewPreview with J and L", async () => {
  const h = await harness();
  try {
    const r = await h.inject("POST", `/preview-jobs/${J}/renew`, { lease: L });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: true });
    assert.deepEqual(h.calls, [["renewPreview", J, L]]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-6: POST /preview-jobs/J/finish calls finishPreview with J, L and decoded artifacts or the validated failure code", async () => {
  const h = await harness();
  try {
    const failure = { lease: L, error: "duration" };
    let r = await h.inject("POST", `/preview-jobs/${J}/finish`, failure);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: finishedReady });
    assert.deepEqual(h.calls, [["finishPreview", J, failure]]);

    h.calls.length = 0;
    h.store.finishPreview = async (...args) => {
      h.calls.push(["finishPreview", ...args]);
      return finishedFailed;
    };
    r = await h.inject("POST", `/preview-jobs/${J}/finish`, failure);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: finishedFailed });
    assert.deepEqual(h.calls, [["finishPreview", J, failure]]);

    h.calls.length = 0;
    h.store.finishPreview = async (...args) => {
      h.calls.push(["finishPreview", ...args]);
      return finishedReady;
    };
    const pair = artifactPair();
    const artifacts = { lease: L, mp4: pair.mp4, vtt: pair.vtt };
    r = await h.inject("POST", `/preview-jobs/${J}/finish`, artifacts);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: finishedReady });
    assert.deepEqual(h.calls, [["finishPreview", J, artifacts]]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-7: GET P/J/video and GET P/J/captions call readPreviewMedia with T, R, J and the kind and serve private no-store media", async () => {
  const h = await harness();
  try {
    let r = await h.inject("GET", `${P}/${J}/video`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["content-type"], "video/mp4");
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.headers["accept-ranges"], "bytes");
    assert.equal(r.rawPayload.equals(videoBytes), true);
    assert.deepEqual(h.calls, [["readPreviewMedia", T, R, J, "video"]]);

    h.calls.length = 0;
    r = await h.inject("GET", `${P}/${J}/captions`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["content-type"].startsWith("text/vtt"), true);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.rawPayload.equals(captionBytes), true);
    assert.deepEqual(h.calls, [["readPreviewMedia", T, R, J, "captions"]]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-8: a valid single video byte range returns 206 with accurate Content-Range and bytes", async () => {
  const h = await harness();
  try {
    const bytes = Buffer.from("0123456789");
    h.store.readPreviewMedia = async (...args) => {
      h.calls.push(["readPreviewMedia", ...args]);
      return bytes;
    };
    const cases = [
      ["bytes=0-3", "bytes 0-3/10", "0123"],
      ["bytes=4-", "bytes 4-9/10", "456789"],
      ["bytes=-3", "bytes 7-9/10", "789"],
      ["bytes=0-99", "bytes 0-9/10", "0123456789"],
      ["bytes=9-9", "bytes 9-9/10", "9"],
      ["bytes=0-999999999999999999999", "bytes 0-9/10", "0123456789"],
      ["bytes=4-999999999999999999999", "bytes 4-9/10", "456789"],
    ];
    for (const [range, contentRange, expected] of cases) {
      h.calls.length = 0;
      const r = await h.inject("GET", `${P}/${J}/video`, undefined, { range });
      assert.equal(r.statusCode, 206, `${range}: ${r.body}`);
      assert.equal(r.headers["content-range"], contentRange, range);
      assert.equal(r.headers["content-length"], String(expected.length), range);
      assert.equal(r.headers["content-type"], "video/mp4", range);
      assert.equal(r.headers["cache-control"], "no-store", range);
      assert.equal(r.headers["accept-ranges"], "bytes", range);
      assert.equal(r.rawPayload.toString("latin1"), expected, range);
      assert.deepEqual(h.calls, [["readPreviewMedia", T, R, J, "video"]], range);
    }
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-9: an unsatisfiable video range returns 416", async () => {
  const h = await harness();
  try {
    const bytes = Buffer.from("0123456789");
    h.store.readPreviewMedia = async (...args) => {
      h.calls.push(["readPreviewMedia", ...args]);
      return bytes;
    };
    for (const range of ["bytes=10-", "bytes=10-20", "bytes=99-", "bytes=-0"]) {
      const r = await h.inject("GET", `${P}/${J}/video`, undefined, { range });
      assert.equal(r.statusCode, 416, `${range}: ${r.body}`);
      assert.equal(r.headers["content-range"], "bytes */10", range);
      assert.equal(r.headers["cache-control"], "no-store", range);
    }
    // A range the route cannot interpret is ignored: the whole video is served.
    for (const range of ["bytes=abc", "bytes=5-2", "bytes=0-1,4-5", "items=0-1"]) {
      const r = await h.inject("GET", `${P}/${J}/video`, undefined, { range });
      assert.equal(r.statusCode, 200, `${range}: ${r.body}`);
      assert.equal(r.rawPayload.equals(bytes), true, range);
    }
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-10: malformed IDs, unknown keys and invalid soundtrack variants return 400 before store access", async () => {
  const h = await harness();
  try {
    const badPaths = [
      ["GET", "/topics/bad/outputs/Video/revisions/" + R + "/previews"],
      ["GET", `/topics/${T}/outputs/Video/revisions/bad/previews`],
      ["GET", `/topics/${H_UPPER}/outputs/Video/revisions/${R}/previews`],
      ["GET", `/topics/${T}/outputs/Video/revisions/${H_UPPER}/previews`],
      ["GET", `${P}/bad/video`],
      ["GET", `${P}/${H_UPPER}/video`],
      ["GET", `${P}/bad/captions`],
      ["GET", `${P}/${H_UPPER}/captions`],
      ["POST", "/topics/bad/outputs/Video/revisions/" + R + "/previews"],
      ["POST", `/topics/${T}/outputs/Video/revisions/bad/previews`],
      ["POST", `/topics/${H_UPPER}/outputs/Video/revisions/${R}/previews`],
      ["POST", `/preview-jobs/${H_UPPER}/inputs/0`],
      ["POST", "/preview-jobs/bad/inputs/0"],
      ["POST", `/preview-jobs/${H_UPPER}/renew`],
      ["POST", "/preview-jobs/bad/renew"],
      ["POST", `/preview-jobs/${H_UPPER}/finish`],
      ["POST", "/preview-jobs/bad/finish"],
    ];
    const validQueue = queue(Q);
    for (const [method, url] of badPaths) {
      const payload =
        method === "POST" && url.endsWith("/previews")
          ? validQueue
          : method === "POST" && url.endsWith("/renew")
            ? { lease: L }
            : method === "POST" && url.includes("/inputs/")
              ? { lease: L }
              : method === "POST"
                ? { lease: L, error: "worker" }
                : undefined;
      const r = await h.inject(method, url, payload);
      assert.equal(r.statusCode, 400, `${method} ${url}: ${r.body}`);
    }

    const badQueues = [
      null,
      [],
      {},
      { requestId: Q, visuals: V },
      { requestId: Q, soundtrack: { kind: "silent" } },
      { requestId: Q, visuals: V, soundtrack: { kind: "silent" }, extra: true },
      { requestId: "bad", visuals: V, soundtrack: { kind: "silent" } },
      { requestId: H_UPPER, visuals: V, soundtrack: { kind: "silent" } },
      { requestId: 42, visuals: V, soundtrack: { kind: "silent" } },
      { requestId: Q, visuals: [V[0], V[1], V[2], V[3]], soundtrack: { kind: "silent" } },
      { requestId: Q, visuals: [...V, V[4]], soundtrack: { kind: "silent" } },
      { requestId: Q, visuals: [V[0], V[1], V[2], V[3], "bad"], soundtrack: { kind: "silent" } },
      { requestId: Q, visuals: [V[0], V[1], V[2], V[3], H_UPPER], soundtrack: { kind: "silent" } },
      { requestId: Q, visuals: [V[0], V[1], V[2], V[3], 42], soundtrack: { kind: "silent" } },
      { requestId: Q, visuals: "visuals", soundtrack: { kind: "silent" } },
      { requestId: Q, visuals: V, soundtrack: null },
      { requestId: Q, visuals: V, soundtrack: [] },
      { requestId: Q, visuals: V, soundtrack: {} },
      { requestId: Q, visuals: V, soundtrack: { kind: "music" } },
      { requestId: Q, visuals: V, soundtrack: { kind: "silent", assetId: W } },
      { requestId: Q, visuals: V, soundtrack: { kind: "wav" } },
      { requestId: Q, visuals: V, soundtrack: { kind: "wav", assetId: null } },
      { requestId: Q, visuals: V, soundtrack: { kind: "wav", assetId: "bad" } },
      { requestId: Q, visuals: V, soundtrack: { kind: "wav", assetId: H_UPPER } },
      { requestId: Q, visuals: V, soundtrack: { kind: "wav", assetId: W, extra: 1 } },
      { requestId: Q, visuals: V, soundtrack: { kind: "narration" } },
      { requestId: Q, visuals: V, soundtrack: { kind: "narration", takeIds: TAKES.slice(0, 4) } },
      { requestId: Q, visuals: V, soundtrack: { kind: "narration", takeIds: [...TAKES, TAKES[0]] } },
      {
        requestId: Q,
        visuals: V,
        soundtrack: { kind: "narration", takeIds: [TAKES[0], TAKES[1], TAKES[2], TAKES[3], null] },
      },
      {
        requestId: Q,
        visuals: V,
        soundtrack: { kind: "narration", takeIds: [TAKES[0], TAKES[1], TAKES[2], TAKES[3], "bad"] },
      },
      {
        requestId: Q,
        visuals: V,
        soundtrack: { kind: "narration", takeIds: [...TAKES], extra: 1 },
      },
    ];
    for (const body of badQueues) {
      const r = await h.inject("POST", P, body);
      assert.equal(r.statusCode, 400, `queue ${JSON.stringify(body)}: ${r.body}`);
    }

    for (const body of [null, [], { extra: true }]) {
      const r = await h.inject("POST", "/preview-jobs/claim", body);
      assert.equal(r.statusCode, 400, `claim ${JSON.stringify(body)}: ${r.body}`);
    }

    const badLeases = [
      null,
      [],
      {},
      { lease: L, extra: true },
      { lease: null },
      { lease: 42 },
      { lease: "bad" },
      { lease: H_UPPER },
      { extra: true },
    ];
    for (const body of badLeases) {
      for (const url of [`/preview-jobs/${J}/renew`, `/preview-jobs/${J}/inputs/0`]) {
        const r = await h.inject("POST", url, body);
        assert.equal(r.statusCode, 400, `${url} ${JSON.stringify(body)}: ${r.body}`);
      }
    }

    for (const index of ["bad", "-1", "1.5", "01", "1e2", "99999999999999999999"]) {
      const r = await h.inject("POST", `/preview-jobs/${J}/inputs/${index}`, { lease: L });
      assert.equal(r.statusCode, 400, `index ${index}: ${r.body}`);
    }

    const badFinishes = [
      null,
      [],
      {},
      { lease: L },
      { error: "worker" },
      { mp4: "AAAA", vtt: "V0VCVlRUCg==" },
      { lease: L, error: "exploded" },
      { lease: L, error: null },
      { lease: L, error: 42 },
      { lease: L, error: "worker", extra: true },
      { lease: L, error: "worker", mp4: "AAAA", vtt: "V0VCVlRUCg==" },
      { lease: L, error: "worker", path: "/tmp/preview.mp4" },
      { lease: L, error: "worker", url: "http://127.0.0.1/preview.mp4" },
      { lease: "bad", error: "worker" },
      { lease: H_UPPER, error: "worker" },
      { lease: 42, error: "worker" },
      { lease: L, mp4: "AAAA" },
      { lease: L, vtt: "V0VCVlRUCg==" },
      { lease: L, mp4: null, vtt: "V0VCVlRUCg==" },
      { lease: L, mp4: "AAAA", vtt: null },
      { lease: L, mp4: 42, vtt: "V0VCVlRUCg==" },
      { lease: L, path: "/tmp/preview.mp4", vtt: "V0VCVlRUCg==" },
      { lease: L, url: "http://127.0.0.1/preview.mp4", vtt: "V0VCVlRUCg==" },
    ];
    for (const body of badFinishes) {
      const r = await h.inject("POST", `/preview-jobs/${J}/finish`, body);
      assert.equal(r.statusCode, 400, `finish ${JSON.stringify(body)}: ${r.body}`);
    }

    assert.deepEqual(h.calls, [], "no rejected request may reach the store");

    // The very same routes still dispatch a usable request.
    const accepted = await h.inject("POST", P, validQueue);
    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.deepEqual(h.calls, [["queuePreview", T, R, validQueue]]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-11: finish rejects malformed base64, broken MP4 boxes or invalid caption cues with 400", async () => {
  const h = await harness();
  try {
    const { mp4, vtt } = artifactPair();
    const bytes = (value) => Buffer.from(value).toString("base64");
    const utf8 = (value) => Buffer.from(value, "utf8").toString("base64");
    const boxBeyondEnd = () => {
      const broken = Buffer.from(syntheticMp4());
      broken.writeUInt32BE(broken.length + 8, 0);
      return broken;
    };
    const tinyBox = () => {
      const ftyp = syntheticMp4({ types: ["ftyp"] });
      const small = Buffer.alloc(8);
      small.writeUInt32BE(4, 0);
      small.write("ftyp", 4, "latin1");
      return Buffer.concat([small, ftyp.subarray(8)]);
    };
    const notUtf8 = Buffer.concat([Buffer.from("WEBVTT\n\n", "latin1"), Buffer.from([0xff, 0xfe])]);
    const refused = [
      ["an empty MP4", { mp4: "", vtt }],
      ["an empty caption document", { mp4, vtt: "" }],
      ["MP4 data that is not base64", { mp4: "not base64 !!", vtt }],
      ["caption data that is not base64", { mp4, vtt: "%%%%" }],
      ["unpadded MP4 base64", { mp4: mp4.replace(/=+$/, ""), vtt }],
      ["an MP4 box past the end of the file", { mp4: bytes(boxBeyondEnd()), vtt }],
      ["an MP4 box smaller than its own header", { mp4: bytes(tinyBox()), vtt }],
      ["a truncated MP4 box", { mp4: bytes(syntheticMp4().subarray(0, 21)), vtt }],
      ["an MP4 without ftyp", { mp4: bytes(syntheticMp4({ types: ["moov", "mdat"] })), vtt }],
      ["an MP4 without moov", { mp4: bytes(syntheticMp4({ types: ["ftyp", "mdat"] })), vtt }],
      ["an MP4 without mdat", { mp4: bytes(syntheticMp4({ types: ["ftyp", "moov"] })), vtt }],
      ["captions that are not UTF-8", { mp4, vtt: bytes(notUtf8) }],
      [
        "captions without a WEBVTT header",
        { mp4, vtt: utf8("00:00.000 --> 00:01.000\nHook caption\n") },
      ],
      ["a cue with one arrow", { mp4, vtt: utf8("WEBVTT\n\n00:00.000 -> 00:01.000\nHook\n") }],
      ["a cue with no arrow", { mp4, vtt: utf8("WEBVTT\n\n00:00.000 00:01.000\nHook\n") }],
      ["a cue that ends where it starts", { mp4, vtt: utf8("WEBVTT\n\n00:01.000 --> 00:01.000\nHook\n") }],
      ["a cue that ends before it starts", { mp4, vtt: utf8("WEBVTT\n\n00:05.000 --> 00:01.000\nHook\n") }],
      ["a cue whose seconds pass fifty-nine", { mp4, vtt: utf8("WEBVTT\n\n00:00.000 --> 00:01.999x\nHook\n") }],
      ["a cue whose minutes pass fifty-nine", { mp4, vtt: utf8("WEBVTT\n\n00:61.000 --> 01:02.000\nHook\n") }],
      ["an identifier with no timing line", { mp4, vtt: utf8("WEBVTT\n\nhook\nNot a timing line\n") }],
      ["a block that is not a cue", { mp4, vtt: utf8("WEBVTT\n\nHook caption\n") }],
      ["a caption document with no cues", { mp4, vtt: utf8("WEBVTT\n\nNOTE nothing to show\n") }],
    ];
    for (const [name, payload] of refused) {
      const r = await h.inject("POST", `/preview-jobs/${J}/finish`, { lease: L, ...payload });
      assert.equal(r.statusCode, 400, `${name}: ${r.body.slice(0, 200)}`);
    }
    assert.deepEqual(h.calls, [], "a malformed artifact pair must not reach the store");

    // A pair the store itself refuses is the same 400, never a stored preview.
    h.store.finishPreview = async (...args) => {
      h.calls.push(["finishPreview", ...args]);
      return { invalid: true };
    };
    const r = await h.inject("POST", `/preview-jobs/${J}/finish`, { lease: L, mp4, vtt });
    assert.equal(r.statusCode, 400, r.body);
    assert.equal(h.calls.length, 1);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-12: finish accepts valid artifacts at both decoded limits", async () => {
  const h = await harness();
  try {
    // 64 KiB of captions beside a small valid MP4.
    const { mp4 } = artifactPair();
    const atCaptionCap = paddedVtt(MAX_CAPTION_BYTES);
    assert.equal(Buffer.byteLength(atCaptionCap, "utf8"), MAX_CAPTION_BYTES);
    const captions = Buffer.from(atCaptionCap, "utf8").toString("base64");
    let r = await h.inject("POST", `/preview-jobs/${J}/finish`, { lease: L, mp4, vtt: captions });
    assert.equal(r.statusCode, 200, r.body.slice(0, 200));
    assert.equal(r.json().ret, 0);
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.calls[0].slice(0, 2), ["finishPreview", J]);
    assert.equal(h.calls[0][2].lease, L);
    assert.equal(h.calls[0][2].mp4, mp4);
    assert.equal(h.calls[0][2].vtt, captions);

    // 64 MiB of MP4 padded with a trailing free box beside five-cue captions.
    h.calls.length = 0;
    const boundary = paddedMp4(MAX_MP4_BYTES);
    assert.equal(boundary.length, MAX_MP4_BYTES);
    const video = boundary.toString("base64");
    assert.equal(video.length, 89478488);
    const smallVtt = Buffer.from(syntheticVtt(), "utf8").toString("base64");
    r = await h.inject("POST", `/preview-jobs/${J}/finish`, { lease: L, mp4: video, vtt: smallVtt });
    assert.equal(r.statusCode, 200, r.body.slice(0, 200));
    assert.equal(r.json().ret, 0);
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.calls[0].slice(0, 2), ["finishPreview", J]);
    assert.equal(h.calls[0][2].lease, L);
    assert.equal(h.calls[0][2].vtt, smallVtt);
    assert.equal(Buffer.from(h.calls[0][2].mp4, "base64").equals(boundary), true);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-13: exceeding either decoded limit or the 90 MiB finish wire limit returns 413", async () => {
  const h = await harness();
  try {
    const { mp4, vtt } = artifactPair();
    // One byte past the 64 KiB decoded caption cap stays under the wire limit.
    const overCaptions = paddedVtt(MAX_CAPTION_BYTES + 1);
    assert.equal(Buffer.byteLength(overCaptions, "utf8"), MAX_CAPTION_BYTES + 1);
    let r = await h.inject("POST", `/preview-jobs/${J}/finish`, {
      lease: L,
      mp4,
      vtt: Buffer.from(overCaptions, "utf8").toString("base64"),
    });
    assert.equal(r.statusCode, 413, r.body.slice(0, 200));

    // One byte past the 64 MiB decoded MP4 cap is still under the 90 MiB wire limit.
    const overVideo = paddedMp4(MAX_MP4_BYTES + 1).toString("base64");
    assert.equal(overVideo.length, 89478488);
    r = await h.inject("POST", `/preview-jobs/${J}/finish`, { lease: L, mp4: overVideo, vtt });
    assert.equal(r.statusCode, 413, r.body.slice(0, 200));
    assert.deepEqual(h.calls, [], "an oversized artifact pair must not reach the store");

    // Trailing JSON whitespace crosses the 90 MiB wire limit: exactly at the
    // limit the body is read and dispatched, one byte more is refused before
    // parsing.
    const exact = JSON.stringify({ lease: L, mp4, vtt });
    const atLimit = exact + " ".repeat(FINISH_WIRE_LIMIT - exact.length);
    assert.equal(atLimit.length, FINISH_WIRE_LIMIT);
    r = await h.inject("POST", `/preview-jobs/${J}/finish`, atLimit);
    assert.equal(r.statusCode, 200, r.body.slice(0, 200));
    assert.equal(r.json().ret, 0);
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.calls[0], ["finishPreview", J, { lease: L, mp4, vtt }]);

    h.calls.length = 0;
    r = await h.inject("POST", `/preview-jobs/${J}/finish`, `${atLimit} `);
    assert.equal(r.statusCode, 413, r.body.slice(0, 200));
    // The wire limit is checked before parsing: a body that is not JSON at all
    // is refused by it and never parsed.
    const garbage = "{" + " ".repeat(FINISH_WIRE_LIMIT);
    r = await h.inject("POST", `/preview-jobs/${J}/finish`, garbage);
    assert.equal(r.statusCode, 413, r.body.slice(0, 200));
    assert.deepEqual(h.calls, [], "an oversized body must never reach the store");
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-14: the existing media and narration routes retain their smaller body limits", async () => {
  const h = await harness();
  try {
    const take = { id: J, revisionId: R, beat: "Hook", voice: "River", seed: 42, state: "ready" };
    h.store.finishTake = async (...args) => {
      h.calls.push(["finishTake", ...args]);
      return take;
    };
    h.store.importMedia = async (...args) => {
      h.calls.push(["importMedia", ...args]);
      return { id: W, name: "demo.png", mime: "image/png", size: 8, rights: "Original work" };
    };

    // The 90 MiB finish limit is scoped to the preview route: a body larger
    // than both smaller limits is read and dispatched there and nowhere else.
    const pair = artifactPair();
    const previewFinish = { lease: L, mp4: pair.mp4, vtt: pair.vtt };
    const previewJson = JSON.stringify(previewFinish);
    const previewBig = previewJson + " ".repeat(17 * 1024 * 1024 - previewJson.length);
    let r = await h.inject("POST", `/preview-jobs/${J}/finish`, previewBig);
    assert.equal(r.statusCode, 200, r.body.slice(0, 200));
    assert.deepEqual(h.calls, [["finishPreview", J, previewFinish]]);
    h.calls.length = 0;

    // Narration finish keeps its 6 MiB wire limit.
    const narration = JSON.stringify({ lease: L, audio: null });
    const narrationAtLimit = narration + " ".repeat(6 * 1024 * 1024 - narration.length);
    r = await h.inject("POST", `/narration-jobs/${J}/finish`, narrationAtLimit);
    assert.equal(r.statusCode, 200, r.body.slice(0, 200));
    assert.equal(h.calls.length, 1);
    h.calls.length = 0;
    r = await h.inject("POST", `/narration-jobs/${J}/finish`, `${narrationAtLimit} `);
    assert.equal(r.statusCode, 413, r.body.slice(0, 200));
    assert.deepEqual(h.calls, []);

    // Media import keeps its 16 MiB wire limit.
    const image = {
      name: "demo.png",
      mime: "image/png",
      base64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64"),
      approved: true,
      rights: "Original work",
    };
    const media = JSON.stringify(image);
    const mediaAtLimit = media + " ".repeat(16 * 1024 * 1024 - media.length);
    r = await h.inject("POST", `/topics/${T}/media`, mediaAtLimit);
    assert.equal(r.statusCode, 201, r.body.slice(0, 200));
    assert.equal(h.calls.length, 1);
    h.calls.length = 0;
    r = await h.inject("POST", `/topics/${T}/media`, `${mediaAtLimit} `);
    assert.equal(r.statusCode, 413, r.body.slice(0, 200));
    assert.deepEqual(h.calls, []);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-15: the store outcome matrix matches the sanitized HTTP status mapping", async () => {
  const h = await harness();
  try {
    const seam = "synthetic-secret postgres://user:pass@host/db";
    const outage = async () => {
      throw new Error(seam);
    };
    const accept = (r) => {
      assert.equal(r.statusCode, 503, r.body);
      assert.equal(r.json().ret, -503);
      assert.equal(r.body.includes("synthetic-secret"), false, "no diagnostic may reach the response");
      assert.equal(r.body.includes("postgres"), false);
      assert.equal(r.body.includes(L), false, "no lease value may reach the response");
    };

    // Missing resource -> 404.
    h.store.readPreview = async () => null;
    assert.equal((await h.inject("GET", P)).statusCode, 404);
    h.store.queuePreview = async () => null;
    assert.equal((await h.inject("POST", P, queue(Q))).statusCode, 404);
    h.store.readPreviewInput = async () => null;
    assert.equal((await h.inject("POST", `/preview-jobs/${J}/inputs/0`, { lease: L })).statusCode, 404);
    h.store.finishPreview = async () => null;
    assert.equal(
      (await h.inject("POST", `/preview-jobs/${J}/finish`, { lease: L, error: "worker" })).statusCode,
      404,
    );
    h.store.readPreviewMedia = async () => null;
    assert.equal((await h.inject("GET", `${P}/${J}/video`)).statusCode, 404);
    assert.equal((await h.inject("GET", `${P}/${J}/captions`)).statusCode, 404);

    // Domain conflict -> 409.
    h.store.queuePreview = async () => ({ conflict: true });
    assert.equal((await h.inject("POST", P, queue(Q))).statusCode, 409);
    h.store.readPreviewInput = async () => ({ conflict: true });
    assert.equal((await h.inject("POST", `/preview-jobs/${J}/inputs/0`, { lease: L })).statusCode, 409);
    h.store.renewPreview = async () => false;
    assert.equal((await h.inject("POST", `/preview-jobs/${J}/renew`, { lease: L })).statusCode, 409);
    h.store.finishPreview = async () => ({ conflict: true });
    assert.equal(
      (await h.inject("POST", `/preview-jobs/${J}/finish`, { lease: L, error: "worker" })).statusCode,
      409,
    );
    const pair = artifactPair();
    assert.equal(
      (await h.inject("POST", `/preview-jobs/${J}/finish`, { lease: L, mp4: pair.mp4, vtt: pair.vtt }))
        .statusCode,
      409,
    );

    // Store-validated invalid and oversized pairs keep their 400 and 413.
    h.store.finishPreview = async () => ({ invalid: true });
    assert.equal(
      (await h.inject("POST", `/preview-jobs/${J}/finish`, { lease: L, error: "worker" })).statusCode,
      400,
    );
    h.store.finishPreview = async () => ({ tooLarge: true });
    let r = await h.inject("POST", `/preview-jobs/${J}/finish`, {
      lease: L,
      mp4: pair.mp4,
      vtt: pair.vtt,
    });
    assert.equal(r.statusCode, 413, r.body);
    assert.equal(r.body.includes(L), false);

    // A successful renew answers true, and an idle claim answers null.
    h.store.renewPreview = async () => true;
    r = await h.inject("POST", `/preview-jobs/${J}/renew`, { lease: L });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: true });
    h.store.claimPreview = async () => null;
    r = await h.inject("POST", "/preview-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: null });

    // Unavailable storage -> sanitized 503 on every preview route.
    for (const name of [
      "readPreview",
      "queuePreview",
      "claimPreview",
      "readPreviewInput",
      "renewPreview",
      "finishPreview",
      "readPreviewMedia",
    ]) {
      h.store[name] = outage;
    }
    accept(await h.inject("GET", P));
    accept(await h.inject("POST", P, queue(Q)));
    accept(await h.inject("POST", "/preview-jobs/claim", {}));
    accept(await h.inject("POST", `/preview-jobs/${J}/inputs/0`, { lease: L }));
    accept(await h.inject("POST", `/preview-jobs/${J}/renew`, { lease: L }));
    accept(await h.inject("POST", `/preview-jobs/${J}/finish`, { lease: L, error: "worker" }));
    accept(await h.inject("POST", `/preview-jobs/${J}/finish`, { lease: L, mp4: pair.mp4, vtt: pair.vtt }));
    accept(await h.inject("GET", `${P}/${J}/video`));
    accept(await h.inject("GET", `${P}/${J}/captions`));
  } finally {
    await h.app.close();
  }
});

test("US-004: the preview routes round-trip queue, claim, input, renew, finish and play through the memory store", async () => {
  delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  try {
    await app.init();
    const store = app.get(TOPIC_STORE);
    const seed = await previewSeed(store, {
      title: "HTTP preview round trip",
      visuals: [PNG, PNG, PNG, PNG, PNG],
    });
    const path = `/topics/${seed.subject.id}/outputs/Video/revisions/${seed.revisionId}/previews`;
    const inject = (method, url, payload) =>
      app.getHttpAdapter().getInstance().inject({
        method,
        url,
        ...(payload === undefined
          ? {}
          : { payload: typeof payload === "string" ? payload : JSON.stringify(payload) }),
        headers: { "content-type": "application/json" },
      });

    let r = await inject("GET", path);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().data.visuals, seed.visuals);
    assert.equal(r.json().data.latest, null);

    r = await inject("POST", path, queueBody(seed, { kind: "silent" }));
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().data.state, "queued");
    const jobId = r.json().data.id;

    // Nothing is playable before the finish.
    assert.equal((await inject("GET", `${path}/${jobId}/video`)).statusCode, 404);

    r = await inject("POST", "/preview-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    const claimed = r.json().data;
    assert.equal(claimed.id, jobId);
    const lease = claimed.lease;

    r = await inject("POST", `/preview-jobs/${jobId}/inputs/0`, { lease });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(
      r.rawPayload.equals(Buffer.from(mediaOf(PNG).base64, "base64")),
      true,
      "the indexed input must be the imported PNG",
    );

    r = await inject("POST", `/preview-jobs/${jobId}/renew`, { lease });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: true });

    const pair = artifactPair();
    r = await inject("POST", `/preview-jobs/${jobId}/finish`, {
      lease,
      mp4: pair.mp4,
      vtt: pair.vtt,
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().data.state, "ready");

    const video = await inject("GET", `${path}/${jobId}/video`);
    assert.equal(video.statusCode, 200, video.body);
    assert.equal(video.headers["content-type"], "video/mp4");
    assert.equal(video.headers["cache-control"], "no-store");
    assert.equal(video.rawPayload.equals(pair.mp4Bytes), true);

    const captions = await inject("GET", `${path}/${jobId}/captions`);
    assert.equal(captions.statusCode, 200, captions.body);
    assert.equal(captions.headers["content-type"].startsWith("text/vtt"), true);
    assert.equal(captions.headers["cache-control"], "no-store");
    assert.equal(captions.rawPayload.equals(pair.vttBytes), true);
  } finally {
    await app.close();
  }
});
