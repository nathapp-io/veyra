/**
 * Private narration routes over HTTP: Fastify injection with the store calls
 * spied through TopicsService for the shapes a request validates and
 * delegates, and the real memory store for what only a saved board, a live
 * lease and a stored recording can produce. Every fixture is synthetic.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";
import { saveHead } from "./decision-cases.mjs";
import {
  MAX_AUDIO_BYTES,
  badAudioFixtures,
  betweenFramesFlac,
  frameSizeBoundedFlac,
  malformedStreamInfoFixtures,
  nonzeroAlignmentPaddingFlac,
  paddedFlac,
  tinyFlac,
  tinyFlacBase64,
  zeroAlignmentPaddingFlac,
} from "./narration-flac.mjs";
import { EXAMPLE_LINES, boardText } from "./narration-store-cases.mjs";
import { cleanBrief } from "./save-revision-cases.mjs";

const T = "11111111-1111-4111-8111-111111111111";
const R = "22222222-2222-4222-8222-222222222222";
const J = "33333333-3333-4333-8333-333333333333";
const A = "44444444-4444-4444-8444-444444444444";
const L = "55555555-5555-4555-8555-555555555555";
/**
 * A canonical lowercase UUID that carries hex letters, so its uppercase form
 * is a different string: an id of digits alone could not tell them apart.
 */
const H = "abcdef01-2345-4678-8abc-def012345678";
const H_UPPER = H.toUpperCase();

/** P: one saved Video revision's private narration routes. */
const P = `/topics/${T}/outputs/Video/revisions/${R}/narration`;

const queue = { id: J, beat: "Hook", line: "Try this.", voice: "River", seed: 42 };
const take = { id: J, revisionId: R, beat: "Hook", voice: "River", seed: 42, state: "ready" };
const view = {
  takes: [take],
  selected: { Hook: J, Setup: null, Change: null, Result: null, Takeaway: null },
};
const select = { beat: "Hook", takeId: J, expected: null };
const claim = { version: 1, id: J, lease: L, line: "Try this.", voice: "River", seed: 42 };
const finish = { lease: L, audio: tinyFlacBase64() };
const failure = { lease: L, audio: null };

/**
 * One app on the memory store whose narration calls are recorded before the
 * store answers with the example fixtures, so every assertion compares the
 * exact arguments the route passed with the envelope it returned.
 */
async function harness() {
  delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  await app.init();
  const store = app.get(TOPIC_STORE);
  const calls = [];
  const defaults = {
    readNarration: async () => view,
    queueTake: async () => view,
    selectTake: async () => view,
    readTakeAudio: async () => tinyFlac(),
    claimTake: async () => claim,
    finishTake: async () => take,
  };
  for (const name of Object.keys(defaults)) {
    store[name] = (...args) => {
      calls.push([name, ...args]);
      return defaults[name](...args);
    };
  }
  const inject = (method, url, payload) =>
    app.getHttpAdapter().getInstance().inject({
      method,
      url,
      ...(payload === undefined
        ? {}
        : { payload: typeof payload === "string" ? payload : JSON.stringify(payload) }),
      headers: { "content-type": "application/json" },
    });
  return { app, store, calls, inject };
}

test("US-004 AC-1..AC-8: narration routes delegate exactly, answer 200 and envelope", async () => {
  const h = await harness();
  try {
    // AC-1: GET P invokes readNarration(T,R).
    let r = await h.inject("GET", P);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: view });
    assert.deepEqual(h.calls.pop(), ["readNarration", T, R]);

    // AC-2: POST P invokes queueTake(T,R,queue) with the exact example fields.
    r = await h.inject("POST", P, queue);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: view });
    assert.deepEqual(h.calls.pop(), ["queueTake", T, R, queue]);

    // AC-3: POST P/selection invokes selectTake(T,R,select) with nullable expected.
    r = await h.inject("POST", `${P}/selection`, select);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: view });
    assert.deepEqual(h.calls.pop(), ["selectTake", T, R, select]);
    const replacing = { beat: "Takeaway", takeId: A, expected: J };
    r = await h.inject("POST", `${P}/selection`, replacing);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(h.calls.pop(), ["selectTake", T, R, replacing]);

    // AC-4: GET P/takes/J/audio invokes readTakeAudio(T,R,J).
    r = await h.inject("GET", `${P}/takes/${J}/audio`);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(h.calls.pop(), ["readTakeAudio", T, R, J]);

    // AC-5: the unchanged FLAC bytes come back with the private response headers.
    assert.equal(r.headers["content-type"], "audio/flac");
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.rawPayload.equals(tinyFlac()), true, "the recording must be the stored bytes");
    assert.equal(r.headers["content-length"], String(tinyFlac().length));

    // AC-6: POST /narration-jobs/claim with {} invokes claimTake().
    r = await h.inject("POST", "/narration-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: claim });
    assert.deepEqual(h.calls.pop(), ["claimTake"]);
    h.store.claimTake = async () => {
      h.calls.push(["claimTake"]);
      return null;
    };
    r = await h.inject("POST", "/narration-jobs/claim", {});
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: null });
    assert.deepEqual(h.calls.pop(), ["claimTake"]);

    // AC-7: POST /narration-jobs/J/finish invokes finishTake(J,finish) for a
    // recording and for a failure report.
    r = await h.inject("POST", `/narration-jobs/${J}/finish`, finish);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: take });
    assert.deepEqual(h.calls.pop(), ["finishTake", J, finish]);
    h.store.finishTake = async (...args) => {
      h.calls.push(["finishTake", ...args]);
      return { id: J, revisionId: R, beat: "Hook", voice: "River", seed: 42, state: "failed" };
    };
    r = await h.inject("POST", `/narration-jobs/${J}/finish`, failure);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().data, {
      id: J,
      revisionId: R,
      beat: "Hook",
      voice: "River",
      seed: 42,
      state: "failed",
    });
    assert.deepEqual(h.calls.pop(), ["finishTake", J, failure]);

    // AC-8: every JSON route answered the ret 0 envelope and nothing else.
    assert.deepEqual(h.calls, []);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-13/AC-15: a missing revision is 404 and storage outages a sanitized 503", async () => {
  const h = await harness();
  try {
    const reached = [];
    for (const name of ["readNarration", "queueTake", "selectTake", "readTakeAudio", "finishTake"]) {
      h.store[name] = async (...args) => {
        reached.push([name, ...args]);
        return null;
      };
    }
    const missing = [
      await h.inject("GET", P),
      await h.inject("POST", P, queue),
      await h.inject("POST", `${P}/selection`, select),
      await h.inject("GET", `${P}/takes/${J}/audio`),
      await h.inject("POST", `/narration-jobs/${J}/finish`, finish),
    ];
    for (const r of missing) assert.equal(r.statusCode, 404, r.body);
    // Each route read the store before answering: the 404 is the store's null,
    // not a route the application never registered.
    assert.deepEqual(
      reached.map(([name]) => name),
      ["readNarration", "queueTake", "selectTake", "readTakeAudio", "finishTake"],
    );
    assert.deepEqual(reached[0], ["readNarration", T, R]);
    assert.deepEqual(reached[3], ["readTakeAudio", T, R, J]);

    for (const name of ["readNarration", "queueTake", "selectTake", "readTakeAudio", "claimTake", "finishTake"]) {
      h.store[name] = async () => {
        throw new Error("synthetic-secret postgres://user:pass@host/db");
      };
    }
    const failed = [
      await h.inject("GET", P),
      await h.inject("POST", P, queue),
      await h.inject("POST", `${P}/selection`, select),
      await h.inject("GET", `${P}/takes/${J}/audio`),
      await h.inject("POST", "/narration-jobs/claim", {}),
      await h.inject("POST", `/narration-jobs/${J}/finish`, finish),
    ];
    for (const r of failed) {
      assert.equal(r.statusCode, 503, r.body);
      assert.equal(r.json().ret, -503);
      assert.equal(r.body.includes("synthetic-secret"), false, "no diagnostic may reach the response");
      assert.equal(r.body.includes("postgres"), false);
    }
  } finally {
    await h.app.close();
  }
});

/** One app on the memory store with a saved Video board and its routes. */
async function savedBoard(title) {
  delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  await app.init();
  const store = app.get(TOPIC_STORE);
  const { subject, brief } = await cleanBrief(store, "Video", title);
  const saved = await saveHead(store, subject, "Video", brief, boardText(EXAMPLE_LINES));
  const revisionId = saved.history[0].revision.id;
  const inject = (method, url, payload) =>
    app.getHttpAdapter().getInstance().inject({
      method,
      url,
      ...(payload === undefined
        ? {}
        : { payload: typeof payload === "string" ? payload : JSON.stringify(payload) }),
      headers: { "content-type": "application/json" },
    });
  return {
    app,
    store,
    topicId: subject.id,
    revisionId,
    path: `/topics/${subject.id}/outputs/Video/revisions/${revisionId}/narration`,
    inject,
  };
}

test("US-004 AC-9: unusable ids, keys, beats, voices and seeds are 400 before any store call", async () => {
  const h = await harness();
  try {
    const badPaths = [
      ["GET", `/topics/bad/outputs/Video/revisions/${R}/narration`],
      ["GET", `/topics/${T}/outputs/Video/revisions/bad/narration`],
      ["GET", `/topics/${H_UPPER}/outputs/Video/revisions/${R}/narration`],
      ["GET", `/topics/${T}/outputs/Video/revisions/${H_UPPER}/narration`],
      ["GET", `/topics/${T}/outputs/Video/revisions/${R}/narration/takes/bad/audio`],
      ["GET", `/topics/${T}/outputs/Video/revisions/${R}/narration/takes/${H_UPPER}/audio`],
      ["POST", `/topics/bad/outputs/Video/revisions/${R}/narration`],
      ["POST", `/topics/${T}/outputs/Video/revisions/bad/narration/selection`],
      ["POST", "/narration-jobs/bad/finish"],
      ["POST", `/narration-jobs/${H_UPPER}/finish`],
    ];
    for (const [method, url] of badPaths) {
      const payload = method === "POST" ? (url.endsWith("/selection") ? select : url.endsWith("/finish") ? failure : queue) : undefined;
      const r = await h.inject(method, url, payload);
      assert.equal(r.statusCode, 400, `${method} ${url}: ${r.body}`);
    }

    const badQueues = [
      null, [], {},
      { beat: "Hook", line: "Try this.", voice: "River", seed: 42 },
      { ...queue, extra: true },
      { ...queue, id: "bad" },
      { ...queue, id: H_UPPER },
      { ...queue, id: 42 },
      { ...queue, beat: "Audio" },
      { ...queue, beat: "hook" },
      { ...queue, beat: 0 },
      { ...queue, line: 42 },
      { ...queue, line: null },
      { ...queue, voice: "Sage" },
      { ...queue, voice: "river" },
      ...[null, "80", 74, 126, 80.5].map((speed) => ({ ...queue, speed })),
      { ...queue, seed: -1 },
      { ...queue, seed: 2147483648 },
      { ...queue, seed: 4.5 },
      { ...queue, seed: "42" },
      { ...queue, seed: null },
    ];
    for (const body of badQueues) {
      const r = await h.inject("POST", P, body);
      assert.equal(r.statusCode, 400, `queue ${JSON.stringify(body)}: ${r.body}`);
    }

    const badSelects = [
      null, [], {},
      { beat: "Hook", takeId: J },
      { ...select, extra: true },
      { ...select, beat: "Audio" },
      { ...select, beat: "hook" },
      { ...select, beat: null },
      { ...select, takeId: "bad" },
      { ...select, takeId: H_UPPER },
      { ...select, takeId: 42 },
      { ...select, expected: "bad" },
      { ...select, expected: H_UPPER },
      { ...select, expected: 42 },
    ];
    for (const body of badSelects) {
      const r = await h.inject("POST", `${P}/selection`, body);
      assert.equal(r.statusCode, 400, `selection ${JSON.stringify(body)}: ${r.body}`);
    }

    const badFinishes = [
      null, [], {},
      { lease: L },
      { audio: null },
      { ...failure, extra: true },
      { lease: "bad", audio: null },
      { lease: H_UPPER, audio: null },
      { lease: 42, audio: null },
      { lease: L, audio: 42 },
      { lease: L, audio: true },
    ];
    for (const body of badFinishes) {
      const r = await h.inject("POST", `/narration-jobs/${J}/finish`, body);
      assert.equal(r.statusCode, 400, `finish ${JSON.stringify(body)}: ${r.body}`);
    }

    for (const body of [null, [], { extra: true }]) {
      const r = await h.inject("POST", "/narration-jobs/claim", body);
      assert.equal(r.statusCode, 400, `claim ${JSON.stringify(body)}: ${r.body}`);
    }

    assert.deepEqual(h.calls, [], "no rejected request may reach the store");

    // The very same routes still dispatch a usable request.
    const accepted = await h.inject("POST", P, queue);
    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.deepEqual(h.calls.pop(), ["queueTake", T, R, queue]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-10: a finish payload no take may store is 400 before any store call", async () => {
  const h = await harness();
  try {
    const refused = [
      ...badAudioFixtures(),
      ["a recording whose alignment padding is not zero", nonzeroAlignmentPaddingFlac().toString("base64")],
    ];
    for (const [name, audio] of refused) {
      const r = await h.inject("POST", `/narration-jobs/${J}/finish`, { lease: L, audio });
      assert.equal(r.statusCode, 400, `${name}: ${r.body.slice(0, 200)}`);
    }
    assert.deepEqual(h.calls, [], "a refused recording must not reach the store");

    // A recording the store itself refuses is the same 400, never a stored take.
    h.store.finishTake = async (...args) => {
      h.calls.push(["finishTake", ...args]);
      return { invalid: true };
    };
    const r = await h.inject("POST", `/narration-jobs/${J}/finish`, finish);
    assert.equal(r.statusCode, 400, r.body);
    assert.deepEqual(h.calls.length, 1);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-10/D-1: the paired alignment fixtures separate valid padding from non-zero padding", async () => {
  const h = await savedBoard("Alignment padding");
  try {
    const id = randomUUID();
    let r = await h.inject("POST", h.path, {
      id,
      beat: "Hook",
      line: EXAMPLE_LINES.Hook,
      voice: "River",
      seed: 42,
    });
    assert.equal(r.statusCode, 200, r.body);
    const claimed = await h.inject("POST", "/narration-jobs/claim", {});
    assert.equal(claimed.statusCode, 200, claimed.body);
    assert.equal(claimed.json().data.id, id);
    const lease = claimed.json().data.lease;

    // The malformed twin is refused at the wire: the take keeps running and
    // has nothing to play.
    r = await h.inject("POST", `/narration-jobs/${id}/finish`, {
      lease,
      audio: nonzeroAlignmentPaddingFlac().toString("base64"),
    });
    assert.equal(r.statusCode, 400, r.body);
    assert.equal((await h.inject("GET", `${h.path}/takes/${id}/audio`)).statusCode, 404);
    let view = (await h.inject("GET", h.path)).json().data;
    assert.equal(view.takes[0].state, "running");

    // The valid twin is the same file with the padding cleared, and it is the
    // recording the take stores.
    const aligned = zeroAlignmentPaddingFlac();
    r = await h.inject("POST", `/narration-jobs/${id}/finish`, {
      lease,
      audio: aligned.toString("base64"),
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().data.state, "ready");
    const audio = await h.inject("GET", `${h.path}/takes/${id}/audio`);
    assert.equal(audio.statusCode, 200);
    assert.equal(audio.rawPayload.equals(aligned), true);
    view = (await h.inject("GET", h.path)).json().data;
    assert.equal(view.takes[0].state, "ready");
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-10: recordings cut between frames or with malformed STREAMINFO headers are 400 and leave the take running", async () => {
  const h = await savedBoard("Between frames");
  try {
    const id = randomUUID();
    let r = await h.inject("POST", h.path, {
      id,
      beat: "Hook",
      line: EXAMPLE_LINES.Hook,
      voice: "River",
      seed: 42,
    });
    assert.equal(r.statusCode, 200, r.body);
    const claimed = await h.inject("POST", "/narration-jobs/claim", {});
    assert.equal(claimed.statusCode, 200, claimed.body);
    assert.equal(claimed.json().data.id, id);
    const lease = claimed.json().data.lease;

    const refused = [
      ["a recording cut off exactly between complete frames", betweenFramesFlac()],
      ...malformedStreamInfoFixtures().map(([name, audio]) => [
        name,
        Buffer.from(audio, "base64"),
      ]),
    ];
    for (const [name, bytes] of refused) {
      r = await h.inject("POST", `/narration-jobs/${id}/finish`, {
        lease,
        audio: bytes.toString("base64"),
      });
      assert.equal(r.statusCode, 400, `${name}: ${r.body.slice(0, 200)}`);
    }
    // No refused recording transitioned the live attempt: it is still running
    // with no recording to play.
    let view = (await h.inject("GET", h.path)).json().data;
    assert.equal(view.takes[0].state, "running");
    assert.equal((await h.inject("GET", `${h.path}/takes/${id}/audio`)).statusCode, 404);

    // The same live lease still finishes with a complete recording.
    r = await h.inject("POST", `/narration-jobs/${id}/finish`, {
      lease,
      audio: tinyFlacBase64(),
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().data.state, "ready");
    view = (await h.inject("GET", h.path)).json().data;
    assert.equal(view.takes[0].state, "ready");
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-10: a recording whose STREAMINFO frame-size bounds admit its own frame is accepted", async () => {
  const h = await savedBoard("Frame size bounds");
  try {
    const id = randomUUID();
    let r = await h.inject("POST", h.path, {
      id,
      beat: "Hook",
      line: EXAMPLE_LINES.Hook,
      voice: "River",
      seed: 42,
    });
    assert.equal(r.statusCode, 200, r.body);
    const claimed = await h.inject("POST", "/narration-jobs/claim", {});
    assert.equal(claimed.statusCode, 200, claimed.body);
    assert.equal(claimed.json().data.id, id);
    const lease = claimed.json().data.lease;

    const bounded = frameSizeBoundedFlac();
    r = await h.inject("POST", `/narration-jobs/${id}/finish`, {
      lease,
      audio: bounded.toString("base64"),
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().data.state, "ready");
    const audio = await h.inject("GET", `${h.path}/takes/${id}/audio`);
    assert.equal(audio.statusCode, 200);
    assert.equal(audio.rawPayload.equals(bounded), true);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-11: a valid 4 MiB recording is accepted under a live lease", async () => {
  const h = await savedBoard("Four mebibytes");
  try {
    const id = randomUUID();
    let r = await h.inject("POST", h.path, {
      id,
      beat: "Hook",
      line: EXAMPLE_LINES.Hook,
      voice: "River",
      seed: 42,
    });
    assert.equal(r.statusCode, 200, r.body);
    const claimed = await h.inject("POST", "/narration-jobs/claim", {});
    assert.equal(claimed.statusCode, 200, claimed.body);
    assert.equal(claimed.json().data.id, id);
    const lease = claimed.json().data.lease;

    const boundary = paddedFlac(MAX_AUDIO_BYTES);
    assert.equal(boundary.length, MAX_AUDIO_BYTES);
    assert.equal(boundary.toString("base64").length, 5592408);
    r = await h.inject("POST", `/narration-jobs/${id}/finish`, {
      lease,
      audio: boundary.toString("base64"),
    });
    assert.equal(r.statusCode, 200, r.body.slice(0, 200));
    assert.equal(r.json().ret, 0);
    assert.equal(r.json().data.id, id);
    assert.equal(r.json().data.state, "ready");

    const audio = await h.inject("GET", `${h.path}/takes/${id}/audio`);
    assert.equal(audio.statusCode, 200);
    assert.equal(audio.headers["content-type"], "audio/flac");
    assert.equal(audio.headers["cache-control"], "no-store");
    assert.equal(audio.rawPayload.length, MAX_AUDIO_BYTES);
    assert.equal(audio.rawPayload.equals(boundary), true, "the 4 MiB recording must round-trip");
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-12: a finish body above 6 MiB is 413 before it is decoded", async () => {
  const h = await harness();
  try {
    // Five mebibytes of audio: 6,990,508 base64 bytes plus the JSON envelope.
    const audio = Buffer.alloc(5 * 1024 * 1024).toString("base64");
    const body = JSON.stringify({ lease: L, audio });
    assert.equal(audio.length, 6990508);
    assert.ok(body.length > 6 * 1024 * 1024);
    const r = await h.inject("POST", `/narration-jobs/${J}/finish`, body);
    assert.equal(r.statusCode, 413, r.body.slice(0, 120));
    // The limit applies to the wire body, so a body that is not even JSON is
    // refused by it and never parsed.
    const garbage = "{" + " ".repeat(7 * 1024 * 1024);
    assert.equal((await h.inject("POST", `/narration-jobs/${J}/finish`, garbage)).statusCode, 413);
    assert.deepEqual(h.calls, [], "an oversized body must never reach the store");

    // The boundary itself is the finish route's: exactly 6 MiB is read and
    // dispatched, one byte more is not, whatever the payload holds.
    const exact = JSON.stringify(finish);
    const padded = exact + " ".repeat(6 * 1024 * 1024 - exact.length);
    assert.equal(padded.length, 6 * 1024 * 1024);
    const accepted = await h.inject("POST", `/narration-jobs/${J}/finish`, padded);
    assert.equal(accepted.statusCode, 200, accepted.body.slice(0, 120));
    assert.deepEqual(h.calls.pop(), ["finishTake", J, finish]);
    assert.equal((await h.inject("POST", `/narration-jobs/${J}/finish`, `${padded} `)).statusCode, 413);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-14: a stale expected choice is 409, and every domain conflict maps there", async () => {
  const h = await harness();
  try {
    for (const name of ["queueTake", "selectTake", "finishTake"]) {
      h.store[name] = async () => ({ conflict: true });
    }
    assert.equal((await h.inject("POST", P, queue)).statusCode, 409);
    assert.equal((await h.inject("POST", `${P}/selection`, select)).statusCode, 409);
    assert.equal((await h.inject("POST", `/narration-jobs/${J}/finish`, finish)).statusCode, 409);
  } finally {
    await h.app.close();
  }

  const real = await savedBoard("Stale selection");
  try {
    const takeId = randomUUID();
    const seeded = await real.store.seedReadyTake(real.topicId, real.revisionId, {
      id: takeId,
      beat: "Hook",
      line: EXAMPLE_LINES.Hook,
      voice: "River",
      seed: 42,
      audio: tinyFlacBase64(),
    });
    assert.equal(seeded.state, "ready");
    const choose = (expected) =>
      real.inject("POST", `${real.path}/selection`, { beat: "Hook", takeId, expected });

    let r = await choose(null);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().data.selected.Hook, takeId);
    // The same request again names an expected choice that is no longer stored.
    r = await choose(null);
    assert.equal(r.statusCode, 409, r.body);
    // Reselecting the stored take with the matching expected choice succeeds unchanged.
    r = await choose(takeId);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().data.selected.Hook, takeId);
    // A different expected choice is stale too.
    r = await choose(A);
    assert.equal(r.statusCode, 409, r.body);
    // The stored choice is still the take the first request made.
    assert.equal((await real.inject("GET", real.path)).json().data.selected.Hook, takeId);
  } finally {
    await real.app.close();
  }
});
