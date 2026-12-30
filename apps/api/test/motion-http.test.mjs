/**
 * Private motion routes over HTTP: Fastify injection with the store calls
 * spied through TopicsService for the shapes each route validates and
 * delegates, the wire limits of the finish and claim routes, and one complete
 * memory-store round trip from queue to claim, finish, playback and choice.
 * Every fixture is synthetic.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";
import { DIRECTION, motionBody, motionSeed } from "./motion-queue-cases.mjs";
import {
  MAX_MOTION_CLIP_BYTES,
  MOTION_CLIP,
  MOTION_CLIP_BYTES,
  base64Of,
  boxBeyondEnd,
  bytesOf,
  headerOnlyMdat,
  paddedClip,
  syntheticMp4,
  tinyBox,
} from "./motion-lease-cases.mjs";
import { CANONICAL_UUID, JPEG, PNG, mediaOf } from "./preview-store-cases.mjs";

// Every case here runs on the memory store; the ambient database URL is
// restored when this file ends so it never leaks to the rest of the process.
const ambientDatabaseUrl = process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_DATABASE_URL;
after(() => {
  if (ambientDatabaseUrl === undefined) delete process.env.VEYRA_DATABASE_URL;
  else process.env.VEYRA_DATABASE_URL = ambientDatabaseUrl;
});

const T = "11111111-1111-4111-8111-111111111111";
const R = "22222222-2222-4222-8222-222222222222";
const J = "33333333-3333-4333-8333-333333333333";
const A = "44444444-4444-4444-8444-444444444444";
const Q = "55555555-5555-4555-8555-555555555555";
const G = "77777777-7777-4777-8777-777777777777";
const L = "66666666-6666-4666-8666-666666666666";
/** A canonical lowercase UUID whose uppercase form is a different string. */
const H = "abcdef01-2345-4678-8abc-def012345678";
const H_UPPER = H.toUpperCase();

/** P: one saved Video revision's private motion routes. */
const P = `/topics/${T}/outputs/Video/revisions/${R}/motion`;

/** The 16 MiB wire limit scoped to the finish route. */
const FINISH_WIRE_LIMIT = 16 * 1024 * 1024;

const queue = {
  requestId: Q,
  beat: "Hook",
  sourceAssetId: A,
  direction: DIRECTION,
  seed: 42,
  workflow: "wan22-i2v-v1",
  allowTransfer: true,
};

const job = {
  id: J,
  revisionId: R,
  beat: "Hook",
  sourceAssetId: A,
  direction: DIRECTION,
  seed: 42,
  workflow: "wan22-i2v-v1",
  state: "queued",
  assetId: null,
};
const view = { revisionId: R, jobs: [job] };
const finished = { ...job, state: "ready" };
const finish = { lease: L, clipBase64: MOTION_CLIP };

const PNG_BYTES = bytesOf(PNG);
const JPEG_BYTES = bytesOf(JPEG);

const claim = {
  version: 1,
  id: J,
  lease: L,
  workflow: "wan22-i2v-v1",
  direction: DIRECTION,
  seed: 42,
  image: { mime: PNG, base64: mediaOf(PNG).base64 },
};

const mediaView = {
  revisionId: R,
  assets: [
    { id: A, name: "hook-still.png", mime: PNG, size: PNG_BYTES.length, rights: "Original work" },
    {
      id: G,
      name: "hook-still-motion.mp4",
      mime: "video/mp4",
      size: MOTION_CLIP_BYTES.length,
      rights: "Original work",
      generated: {
        jobId: J,
        sourceAssetId: A,
        revisionId: R,
        beat: "Hook",
        workflow: "wan22-i2v-v1",
      },
    },
  ],
  slots: { Hook: G, Setup: null, Change: null, Result: null, Takeaway: null, Audio: null },
};

/**
 * One app on the memory store whose motion calls are recorded before the
 * store answers with the example fixtures, so every assertion compares the
 * exact arguments a route passed with the envelope it returned.
 */
async function harness() {
  const app = await createApp();
  await app.init();
  const store = app.get(TOPIC_STORE);
  const calls = [];
  const defaults = {
    readMotion: async () => view,
    queueMotion: async () => job,
    claimMotion: async () => claim,
    finishMotion: async () => finished,
    readMotionBytes: async (_topicId, _revisionId, _jobId, kind) =>
      kind === "source" ? PNG_BYTES : MOTION_CLIP_BYTES,
    chooseMotion: async () => mediaView,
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

/** One app on the memory store with a saved Color board and assigned stills. */
async function motionApp(title) {
  const app = await createApp();
  await app.init();
  const store = app.get(TOPIC_STORE);
  const seed = await motionSeed(store, { title });
  const inject = (method, url, payload, headers = {}) =>
    app.getHttpAdapter().getInstance().inject({
      method,
      url,
      ...(payload === undefined
        ? {}
        : { payload: typeof payload === "string" ? payload : JSON.stringify(payload) }),
      headers: { "content-type": "application/json", ...headers },
    });
  return {
    app,
    store,
    seed,
    path: `/topics/${seed.subject.id}/outputs/Video/revisions/${seed.revisionId}/motion`,
    inject,
  };
}

test("US-005 AC-1: GET P reads the revision view and POST P delegates a valid request", async () => {
  const h = await harness();
  try {
    let r = await h.inject("GET", P);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: view });
    assert.deepEqual(h.calls, [["readMotion", T, R]]);

    h.calls.length = 0;
    r = await h.inject("POST", P, queue);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: job });
    assert.deepEqual(h.calls, [["queueMotion", T, R, queue]]);
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-2: POST P rejects missing or false consent, extra keys, unknown workflow and Audio", async () => {
  const h = await harness();
  try {
    const { allowTransfer: _omitted, ...noConsent } = queue;
    const refused = [
      noConsent,
      { ...queue, allowTransfer: false },
      { ...queue, allowTransfer: "true" },
      { ...queue, allowTransfer: null },
      { ...queue, extra: true },
      { ...queue, workflow: "wan22-i2v-v2" },
      { ...queue, workflow: 1 },
      { ...queue, beat: "Audio" },
      { ...queue, beat: "hook" },
      { ...queue, beat: null },
      {},
      null,
      [],
    ];
    for (const body of refused) {
      const r = await h.inject("POST", P, body);
      assert.equal(r.statusCode, 400, `${JSON.stringify(body)}: ${r.body}`);
    }
    assert.deepEqual(h.calls, [], "no refused request may reach the store");
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-3: POST P trims directions of 1 and 500 code points and rejects blank, 501, NUL and isolated surrogates", async () => {
  const h = await harness();
  try {
    const accepted = [
      ["  a  ", "a"],
      [`  ${"😀".repeat(500)}  `, "😀".repeat(500)],
    ];
    for (const [direction, expected] of accepted) {
      const r = await h.inject("POST", P, { ...queue, direction });
      assert.equal(r.statusCode, 200, `${JSON.stringify(direction).slice(0, 40)}: ${r.body}`);
      assert.deepEqual(h.calls.pop(), [
        "queueMotion",
        T,
        R,
        { ...queue, direction: expected },
      ]);
    }

    const refused = [
      "",
      "   ",
      "\t\n",
      "x".repeat(501),
      "😀".repeat(501),
      "Push\0in",
      "Push in\0",
      "Push in \ud800",
      "\udc00 Push",
      42,
      null,
    ];
    for (const direction of refused) {
      const r = await h.inject("POST", P, { ...queue, direction });
      assert.equal(r.statusCode, 400, `${JSON.stringify(direction)}: ${r.body}`);
    }
    assert.deepEqual(h.calls, [], "no refused direction may reach the store");
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-4: POST P accepts seed 0 and 2147483647 and rejects negative, fractional or larger seeds", async () => {
  const h = await harness();
  try {
    for (const seed of [0, 2147483647]) {
      const r = await h.inject("POST", P, { ...queue, seed });
      assert.equal(r.statusCode, 200, `${seed}: ${r.body}`);
      assert.deepEqual(h.calls.pop(), ["queueMotion", T, R, { ...queue, seed }]);
    }
    for (const seed of [-1, 1.5, 2147483648, "42", null, true]) {
      const r = await h.inject("POST", P, { ...queue, seed });
      assert.equal(r.statusCode, 400, `${JSON.stringify(seed)}: ${r.body}`);
    }
    assert.deepEqual(h.calls, [], "no refused seed may reach the store");
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-5: motion routes reject malformed UUIDs and map missing resources to 404 and conflicts to 409", async () => {
  const h = await harness();
  try {
    const choice = { action: "use", expectedAssetId: A };
    const badPaths = [
      ["GET", `/topics/bad/outputs/Video/revisions/${R}/motion`],
      ["GET", `/topics/${T}/outputs/Video/revisions/bad/motion`],
      ["GET", `/topics/${H_UPPER}/outputs/Video/revisions/${R}/motion`],
      ["GET", `/topics/${T}/outputs/Video/revisions/${H_UPPER}/motion`],
      ["POST", `/topics/bad/outputs/Video/revisions/${R}/motion`, queue],
      ["POST", `/topics/${T}/outputs/Video/revisions/bad/motion`, queue],
      ["GET", `${P}/bad/source`],
      ["GET", `${P}/${H_UPPER}/source`],
      ["GET", `${P}/bad/clip`],
      ["GET", `${P}/${H_UPPER}/clip`],
      ["POST", `${P}/bad/choice`, choice],
      ["POST", `${P}/${H_UPPER}/choice`, choice],
      ["POST", "/motion-jobs/bad/finish", finish],
      ["POST", `/motion-jobs/${H_UPPER}/finish`, finish],
    ];
    for (const [method, url, payload] of badPaths) {
      const r = await h.inject(method, url, payload);
      assert.equal(r.statusCode, 400, `${method} ${url}: ${r.body}`);
    }
    assert.deepEqual(h.calls, [], "no malformed path may reach the store");

    // Missing or foreign resources map to 404.
    h.store.readMotion = async () => null;
    h.store.queueMotion = async () => null;
    h.store.readMotionBytes = async () => null;
    h.store.chooseMotion = async () => null;
    h.store.finishMotion = async () => null;
    let r = await h.inject("GET", P);
    assert.equal(r.statusCode, 404, r.body);
    r = await h.inject("POST", P, queue);
    assert.equal(r.statusCode, 404, r.body);
    r = await h.inject("GET", `${P}/${J}/source`);
    assert.equal(r.statusCode, 404, r.body);
    r = await h.inject("GET", `${P}/${J}/clip`);
    assert.equal(r.statusCode, 404, r.body);
    r = await h.inject("POST", `${P}/${J}/choice`, choice);
    assert.equal(r.statusCode, 404, r.body);
    r = await h.inject("POST", `/motion-jobs/${J}/finish`, finish);
    assert.equal(r.statusCode, 404, r.body);

    // Domain conflicts map to 409.
    h.store.queueMotion = async () => ({ conflict: true });
    h.store.chooseMotion = async () => ({ conflict: true });
    h.store.finishMotion = async () => ({ conflict: true });
    r = await h.inject("POST", P, queue);
    assert.equal(r.statusCode, 409, r.body);
    r = await h.inject("POST", `${P}/${J}/choice`, choice);
    assert.equal(r.statusCode, 409, r.body);
    r = await h.inject("POST", `/motion-jobs/${J}/finish`, finish);
    assert.equal(r.statusCode, 409, r.body);
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-6: POST /motion-jobs/claim rejects objects with extra keys", async () => {
  const h = await harness();
  try {
    for (const body of [{ extra: true }, { lease: L }, { "": 1 }, null, [], 42]) {
      const r = await h.inject("POST", "/motion-jobs/claim", body);
      assert.equal(r.statusCode, 400, `${JSON.stringify(body)}: ${r.body}`);
    }
    assert.deepEqual(h.calls, [], "a refused claim must not reach the store");
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-7: POST /motion-jobs/claim with {} returns enveloped null when idle", async () => {
  const h = await harness();
  try {
    h.store.claimMotion = async (...args) => {
      h.calls.push(["claimMotion", ...args]);
      return null;
    };
    const r = await h.inject("POST", "/motion-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: null });
    assert.deepEqual(h.calls, [["claimMotion"]]);
  } finally {
    await h.app.close();
  }

  // A freshly initialized memory store is idle as well.
  const app = await createApp();
  try {
    await app.init();
    const r = await app.getHttpAdapter().getInstance().inject({
      method: "POST",
      url: "/motion-jobs/claim",
      payload: "{}",
      headers: { "content-type": "application/json" },
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: null });
  } finally {
    await app.close();
  }
});

test("US-005 F1: worker claim and finish responses carry Cache-Control: no-store", async () => {
  const h = await harness();
  try {
    // The claim carries the still's private bytes, so no cache may keep it.
    let r = await h.inject("POST", "/motion-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["cache-control"], "no-store", "claim response");
    assert.deepEqual(r.json(), { ret: 0, data: claim });

    // An idle claim is private in the same way.
    h.store.claimMotion = async () => null;
    r = await h.inject("POST", "/motion-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["cache-control"], "no-store", "idle claim response");
    assert.deepEqual(r.json(), { ret: 0, data: null });

    // The finish response reports the worker's terminal outcome privately.
    r = await h.inject("POST", `/motion-jobs/${J}/finish`, finish);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["cache-control"], "no-store", "finish response");
    assert.deepEqual(r.json(), { ret: 0, data: finished });
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-8: a queued job reaches claim, finish, playback and choice with matching identity and bytes", async () => {
  const h = await motionApp("Motion HTTP round trip");
  try {
    const source = bytesOf(PNG);
    const body = motionBody(h.seed, "Hook");
    const crop = await h.inject("GET", h.path + "/still/" + body.sourceAssetId);
    assert.equal(crop.statusCode, 200);
    assert.equal(crop.headers["cache-control"], "private, no-store");
    assert.equal(crop.headers["content-type"], PNG);
    assert.deepEqual(crop.rawPayload, source);
    assert.equal((await h.inject("GET", h.path + "/still/" + randomUUID())).statusCode, 404);
    let r = await h.inject("GET", h.path);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: { revisionId: h.seed.revisionId, jobs: [] } });

    r = await h.inject("POST", h.path, body);
    assert.equal(r.statusCode, 200, r.body);
    const queued = r.json().data;
    assert.deepEqual(queued, {
      id: queued.id,
      revisionId: h.seed.revisionId,
      beat: "Hook",
      sourceAssetId: h.seed.visuals[0],
      direction: DIRECTION,
      seed: 42,
      workflow: "wan22-i2v-v1",
      state: "queued",
      assetId: null,
    });
    assert.match(queued.id, CANONICAL_UUID);
    const jobId = queued.id;

    r = await h.inject("GET", h.path);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), {
      ret: 0,
      data: { revisionId: h.seed.revisionId, jobs: [queued] },
    });

    // The source still is readable as soon as the job exists, and no clip is.
    r = await h.inject("GET", `${h.path}/${jobId}/source`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["content-type"], PNG);
    assert.equal(r.rawPayload.equals(source), true, "the source must be the imported still");
    assert.equal((await h.inject("GET", `${h.path}/${jobId}/clip`)).statusCode, 404);

    r = await h.inject("POST", "/motion-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    const claimed = r.json().data;
    assert.deepEqual(claimed, {
      version: 1,
      id: jobId,
      lease: claimed.lease,
      workflow: "wan22-i2v-v1",
      direction: DIRECTION,
      seed: 42,
      image: { mime: PNG, base64: mediaOf(PNG).base64 },
    });
    assert.match(claimed.lease, CANONICAL_UUID);

    r = await h.inject("POST", `/motion-jobs/${jobId}/finish`, {
      lease: claimed.lease,
      clipBase64: MOTION_CLIP,
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: { ...queued, state: "ready" } });

    // The ready candidate plays back byte for byte.
    r = await h.inject("GET", `${h.path}/${jobId}/clip`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["content-type"], "video/mp4");
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.rawPayload.equals(MOTION_CLIP_BYTES), true, "the clip must be the exact candidate");

    // Use promotes the exact clip to one generated MP4 asset...
    r = await h.inject("POST", `${h.path}/${jobId}/choice`, {
      action: "use",
      expectedAssetId: h.seed.visuals[0],
    });
    assert.equal(r.statusCode, 200, r.body);
    const used = r.json().data;
    const generatedId = used.slots.Hook;
    assert.match(generatedId, CANONICAL_UUID);
    assert.notEqual(generatedId, h.seed.visuals[0]);
    assert.deepEqual(used.assets.find((asset) => asset.id === generatedId), {
      id: generatedId,
      name: "demo-png-motion.mp4",
      mime: "video/mp4",
      size: MOTION_CLIP_BYTES.length,
      rights: "Original work",
      generated: {
        jobId,
        sourceAssetId: h.seed.visuals[0],
        revisionId: h.seed.revisionId,
        beat: "Hook",
        workflow: "wan22-i2v-v1",
      },
    });

    // ...the job names it, the clip still serves those bytes and the source still reads.
    r = await h.inject("GET", h.path);
    assert.equal(r.json().data.jobs[0].assetId, generatedId);
    r = await h.inject("GET", `${h.path}/${jobId}/clip`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.rawPayload.equals(MOTION_CLIP_BYTES), true);
    r = await h.inject("GET", `${h.path}/${jobId}/source`);
    assert.equal(r.rawPayload.equals(source), true);

    // Restore reselects the original still and keeps the promoted clip.
    r = await h.inject("POST", `${h.path}/${jobId}/choice`, {
      action: "restore",
      expectedAssetId: generatedId,
    });
    assert.equal(r.statusCode, 200, r.body);
    const restored = r.json().data;
    assert.equal(restored.slots.Hook, h.seed.visuals[0]);
    assert.equal(restored.assets.some((asset) => asset.id === generatedId), true);
    assert.equal((await h.inject("GET", h.path)).json().data.jobs[0].assetId, generatedId);
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-9: POST /motion-jobs/J/finish accepts a 16 MiB padded JSON body and rejects one extra byte", async () => {
  const h = await harness();
  try {
    const exact = JSON.stringify(finish);
    const atLimit = exact + " ".repeat(FINISH_WIRE_LIMIT - exact.length);
    assert.equal(atLimit.length, FINISH_WIRE_LIMIT);
    let r = await h.inject("POST", `/motion-jobs/${J}/finish`, atLimit);
    assert.equal(r.statusCode, 200, r.body.slice(0, 200));
    assert.deepEqual(r.json(), { ret: 0, data: finished });
    assert.deepEqual(h.calls, [["finishMotion", J, finish]]);

    h.calls.length = 0;
    r = await h.inject("POST", `/motion-jobs/${J}/finish`, `${atLimit} `);
    assert.equal(r.statusCode, 413, r.body.slice(0, 200));
    assert.deepEqual(h.calls, []);

    // The limit is checked before parsing: a body that is not JSON at all is
    // refused by it and never parsed.
    r = await h.inject("POST", `/motion-jobs/${J}/finish`, "{" + " ".repeat(FINISH_WIRE_LIMIT));
    assert.equal(r.statusCode, 413, r.body.slice(0, 200));
    assert.deepEqual(h.calls, []);
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-10: POST /motion-jobs/claim retains the default body limit on a 2 MiB padded request", async () => {
  const h = await harness();
  try {
    // The route itself reads its small body under the default limit...
    let r = await h.inject("POST", "/motion-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(h.calls.pop(), ["claimMotion"]);

    // ...and the 2 MiB padding crosses the default limit before it is parsed.
    const exact = JSON.stringify({});
    const padded = exact + " ".repeat(2 * 1024 * 1024 - exact.length);
    assert.equal(padded.length, 2 * 1024 * 1024);
    r = await h.inject("POST", "/motion-jobs/claim", padded);
    assert.equal(r.statusCode, 413, r.body.slice(0, 120));
    assert.deepEqual(h.calls, [], "an oversized claim must never reach the store");
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-11: POST /motion-jobs/J/finish distinguishes invalid bytes, oversized clips and stale leases by status", async () => {
  const h = await harness();
  try {
    const invalid = [
      ["non-base64 text", "not base64 !!"],
      ["unpadded base64", MOTION_CLIP.replace(/=+$/, "")],
      ["an empty clip", ""],
      ["a path instead of bytes", "/tmp/motion-clip.mp4"],
      ["a number instead of text", 42],
      ["an MP4 box past the end", base64Of(boxBeyondEnd())],
      ["a box smaller than its header", base64Of(tinyBox())],
      ["an MP4 without moov", base64Of(syntheticMp4({ types: ["ftyp", "mdat"] }))],
      ["a header-only mdat", base64Of(headerOnlyMdat())],
    ];
    for (const [name, clipBase64] of invalid) {
      const r = await h.inject("POST", `/motion-jobs/${J}/finish`, { lease: L, clipBase64 });
      assert.equal(r.statusCode, 400, `${name}: ${r.body.slice(0, 200)}`);
    }

    // One byte past the 10 MiB decoded clip limit, still under the 16 MiB wire limit.
    const over = paddedClip(MAX_MOTION_CLIP_BYTES + 1);
    assert.equal(over.length, MAX_MOTION_CLIP_BYTES + 1);
    let r = await h.inject("POST", `/motion-jobs/${J}/finish`, {
      lease: L,
      clipBase64: over.toString("base64"),
    });
    assert.equal(r.statusCode, 413, r.body.slice(0, 200));
    assert.deepEqual(h.calls, [], "a refused clip must not reach the store");

    // The store's own outcomes keep their 400, 413 and 409 mappings.
    h.store.finishMotion = async () => ({ invalid: true });
    assert.equal((await h.inject("POST", `/motion-jobs/${J}/finish`, finish)).statusCode, 400);
    h.store.finishMotion = async () => ({ tooLarge: true });
    assert.equal((await h.inject("POST", `/motion-jobs/${J}/finish`, finish)).statusCode, 413);
    h.store.finishMotion = async () => ({ conflict: true });
    assert.equal((await h.inject("POST", `/motion-jobs/${J}/finish`, finish)).statusCode, 409);
  } finally {
    await h.app.close();
  }

  // A stale lease on the real store is 409 and leaves the attempt running.
  const real = await motionApp("Stale motion lease");
  try {
    let r = await real.inject("POST", real.path, motionBody(real.seed, "Hook"));
    assert.equal(r.statusCode, 200, r.body);
    const jobId = r.json().data.id;
    r = await real.inject("POST", "/motion-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    const claimed = r.json().data;
    r = await real.inject("POST", `/motion-jobs/${jobId}/finish`, {
      lease: randomUUID(),
      clipBase64: MOTION_CLIP,
    });
    assert.equal(r.statusCode, 409, r.body);
    assert.equal((await real.inject("GET", real.path)).json().data.jobs[0].state, "running");
    r = await real.inject("POST", `/motion-jobs/${jobId}/finish`, {
      lease: claimed.lease,
      clipBase64: MOTION_CLIP,
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().data.state, "ready");
  } finally {
    await real.app.close();
  }
});

test("US-005 AC-12: GET P/J/source returns the source MIME and private bytes without a JSON envelope", async () => {
  const h = await harness();
  try {
    let r = await h.inject("GET", `${P}/${J}/source`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["content-type"], PNG);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.rawPayload.equals(PNG_BYTES), true);
    assert.equal(
      r.rawPayload.toString("latin1").startsWith('{"ret"'),
      false,
      "a binary read has no JSON envelope",
    );
    assert.deepEqual(h.calls, [["readMotionBytes", T, R, J, "source"]]);

    h.calls.length = 0;
    h.store.readMotionBytes = async (...args) => {
      h.calls.push(["readMotionBytes", ...args]);
      return JPEG_BYTES;
    };
    r = await h.inject("GET", `${P}/${J}/source`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["content-type"], JPEG);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.rawPayload.equals(JPEG_BYTES), true);
    assert.deepEqual(h.calls, [["readMotionBytes", T, R, J, "source"]]);
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-13: GET P/J/clip returns the full MP4, a valid partial range and 416 for an unsatisfiable range", async () => {
  const h = await harness();
  try {
    let r = await h.inject("GET", `${P}/${J}/clip`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["content-type"], "video/mp4");
    assert.equal(r.headers["accept-ranges"], "bytes");
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.rawPayload.equals(MOTION_CLIP_BYTES), true);
    assert.deepEqual(h.calls, [["readMotionBytes", T, R, J, "clip"]]);

    const bytes = Buffer.from("0123456789");
    h.store.readMotionBytes = async (...args) => {
      h.calls.push(["readMotionBytes", ...args]);
      return bytes;
    };
    const ranges = [
      ["bytes=0-3", "bytes 0-3/10", "0123"],
      ["bytes=4-", "bytes 4-9/10", "456789"],
      ["bytes=-3", "bytes 7-9/10", "789"],
      ["bytes=0-99", "bytes 0-9/10", "0123456789"],
    ];
    for (const [range, contentRange, expected] of ranges) {
      h.calls.length = 0;
      r = await h.inject("GET", `${P}/${J}/clip`, undefined, { range });
      assert.equal(r.statusCode, 206, `${range}: ${r.body}`);
      assert.equal(r.headers["content-range"], contentRange, range);
      assert.equal(r.headers["content-length"], String(expected.length), range);
      assert.equal(r.headers["content-type"], "video/mp4", range);
      assert.equal(r.headers["cache-control"], "no-store", range);
      assert.equal(r.headers["accept-ranges"], "bytes", range);
      assert.equal(r.rawPayload.toString("latin1"), expected, range);
      assert.deepEqual(h.calls, [["readMotionBytes", T, R, J, "clip"]], range);
    }
    for (const range of ["bytes=10-", "bytes=10-20", "bytes=-0"]) {
      h.calls.length = 0;
      r = await h.inject("GET", `${P}/${J}/clip`, undefined, { range });
      assert.equal(r.statusCode, 416, `${range}: ${r.body}`);
      assert.equal(r.headers["content-range"], "bytes */10", range);
      assert.equal(r.headers["cache-control"], "no-store", range);
      assert.deepEqual(h.calls, [["readMotionBytes", T, R, J, "clip"]], range);
    }
    // A range the route cannot interpret serves the whole clip.
    for (const range of ["bytes=abc", "bytes=5-2", "bytes=0-1,4-5", "items=0-1"]) {
      h.calls.length = 0;
      r = await h.inject("GET", `${P}/${J}/clip`, undefined, { range });
      assert.equal(r.statusCode, 200, `${range}: ${r.body}`);
      assert.equal(r.rawPayload.equals(bytes), true, range);
    }
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-14: GET P and both binary paths return no-store headers", async () => {
  const h = await harness();
  try {
    const listed = await h.inject("GET", P);
    assert.equal(listed.statusCode, 200, listed.body);
    assert.equal(listed.headers["content-type"].startsWith("application/json"), true);
    assert.equal(listed.headers["cache-control"], "no-store");

    for (const [suffix, type] of [
      ["source", PNG],
      ["clip", "video/mp4"],
    ]) {
      const r = await h.inject("GET", `${P}/${J}/${suffix}`);
      assert.equal(r.statusCode, 200, r.body);
      assert.equal(r.headers["cache-control"], "no-store", suffix);
      assert.equal(r.headers["content-type"], type, suffix);
    }
  } finally {
    await h.app.close();
  }
});

test("US-005 AC-15: POST P/J/choice rejects missing guards and unknown actions and returns MediaView for use and restore", async () => {
  const h = await harness();
  try {
    const refused = [
      {},
      { action: "use" },
      { expectedAssetId: A },
      { action: "use", expectedAssetId: null },
      { action: "use", expectedAssetId: "not-a-uuid" },
      { action: "use", expectedAssetId: H_UPPER },
      { action: "publish", expectedAssetId: A },
      { action: "USE", expectedAssetId: A },
      { action: "use", expectedAssetId: A, extra: true },
      null,
      [],
    ];
    for (const body of refused) {
      const r = await h.inject("POST", `${P}/${J}/choice`, body);
      assert.equal(r.statusCode, 400, `${JSON.stringify(body)}: ${r.body}`);
    }
    assert.deepEqual(h.calls, [], "no refused choice may reach the store");

    const use = { action: "use", expectedAssetId: A };
    let r = await h.inject("POST", `${P}/${J}/choice`, use);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: mediaView });
    assert.deepEqual(h.calls.pop(), ["chooseMotion", T, R, J, use]);

    const restore = { action: "restore", expectedAssetId: G };
    r = await h.inject("POST", `${P}/${J}/choice`, restore);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: mediaView });
    assert.deepEqual(h.calls.pop(), ["chooseMotion", T, R, J, restore]);
  } finally {
    await h.app.close();
  }

  // The real store answers a full MediaView for both actions.
  const real = await motionApp("Motion HTTP choice");
  try {
    let r = await real.inject("POST", real.path, motionBody(real.seed, "Hook"));
    assert.equal(r.statusCode, 200, r.body);
    const jobId = r.json().data.id;
    r = await real.inject("POST", "/motion-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    const lease = r.json().data.lease;
    r = await real.inject("POST", `/motion-jobs/${jobId}/finish`, {
      lease,
      clipBase64: MOTION_CLIP,
    });
    assert.equal(r.statusCode, 200, r.body);

    r = await real.inject("POST", `${real.path}/${jobId}/choice`, {
      action: "use",
      expectedAssetId: real.seed.visuals[0],
    });
    assert.equal(r.statusCode, 200, r.body);
    const used = r.json().data;
    assert.equal(used.revisionId, real.seed.revisionId);
    assert.equal(Array.isArray(used.assets), true);
    assert.notEqual(used.slots.Hook, real.seed.visuals[0]);
    const generatedId = used.slots.Hook;

    r = await real.inject("POST", `${real.path}/${jobId}/choice`, {
      action: "restore",
      expectedAssetId: generatedId,
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().data.slots.Hook, real.seed.visuals[0]);
  } finally {
    await real.app.close();
  }
});

test("AI motion plan route requires text consent and returns the configured model's suggestion", async (t) => {
  const { AiService } = await import("../dist/modules/ai/ai.service.js");
  const app = await createApp();
  t.after(() => app.close());
  const ai = app.get(AiService);
  const pair = {provider:"mock",modelId:"planner"};
  const plan = {treatment:"graphic",reason:"Keep the measurements exact.",direction:""};
  let count = 0;
  t.mock.method(ai, "options", () => ({pairs:[pair]}));
  t.mock.method(ai, "loadSdk", async () => ({
    piProviders: async () => [],
    piProtocols: () => [],
    createClient: () => ({
      model: () => ({}),
      complete: async () => {
        count++;
        return {text:JSON.stringify(plan),stopReason:"stop"};
      },
    }),
  }));
  await app.init();
  const send = confirmed => app.getHttpAdapter().getInstance().inject({
    url:"/ai/motion-plan",method:"POST",payload:{
      ...pair,confirmed,beat:"Result",scene:{seconds:4,line:"A measured value",note:"",caption:"Result"},
    }
  });
  assert.equal((await send(false)).statusCode,400);
  assert.equal(count,0);
  assert.deepEqual((await send(true)).json().data,plan);
  assert.equal(count,1);
});
