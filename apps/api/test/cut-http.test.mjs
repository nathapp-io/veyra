/**
 * Private cut review and export routes over HTTP: Fastify injection with the
 * store calls spied through TopicsService for the shapes each route validates
 * and delegates, the boundary fixtures for decisions and positions, and the
 * real memory store for one full review -> approve -> export round trip. Every
 * fixture is synthetic.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";
import { cutPair, eligibleCut, queueCut } from "./cut-review-cases.mjs";

// Every suite in this process stays database-free: unset the application URL
// for this file only and restore whatever the run started with afterwards.
const ambientDatabaseUrl = process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_DATABASE_URL;
after(() => {
  if (ambientDatabaseUrl === undefined) delete process.env.VEYRA_DATABASE_URL;
  else process.env.VEYRA_DATABASE_URL = ambientDatabaseUrl;
});

const T = "11111111-1111-4111-8111-111111111111";
const R = "22222222-2222-4222-8222-222222222222";
const J = "33333333-3333-4333-8333-333333333333";
/** A canonical lowercase UUID whose uppercase form is a different string. */
const H = "abcdef01-2345-4678-8abc-def012345678";
const H_UPPER = H.toUpperCase();

/** The one route prefix of a cut: a saved Video revision's preview job. */
const base = (topicId = T, revisionId = R, jobId = J) =>
  `/topics/${topicId}/outputs/Video/revisions/${revisionId}/previews/${jobId}`;

/** The review read and write, and the two artifact exports of one cut. */
const REVIEW = `${base()}/review`;
const VIDEO = `${base()}/export/video`;
const CAPTIONS = `${base()}/export/captions`;

/** The seven fields every CutReview carries, sorted. */
const REVIEW_FIELDS = [
  "blockedBy",
  "canDecide",
  "canExport",
  "decision",
  "jobId",
  "revisionId",
  "topicId",
];

/** The exact body approval posts: one discriminant and nothing else. */
const APPROVAL = { status: "Approved" };

/** The exact feedback a creator sends after seeking the player. */
const FEEDBACK = { status: "Changes requested", positionMs: 12340, note: "Hold the result longer" };

/** An undecided, unblocked cut: it may be decided and may not export. */
const undecided = {
  topicId: T,
  revisionId: R,
  jobId: J,
  decision: null,
  canDecide: true,
  canExport: false,
  blockedBy: null,
};

/** A historical ready cut: its approval is retained, superseded blocks both. */
const historical = {
  topicId: T,
  revisionId: R,
  jobId: J,
  decision: { status: "Approved" },
  canDecide: false,
  canExport: false,
  blockedBy: "superseded",
};

/** The projection after approving an eligible cut: export is now allowed. */
const approved = {
  topicId: T,
  revisionId: R,
  jobId: J,
  decision: { status: "Approved" },
  canDecide: false,
  canExport: true,
  blockedBy: null,
};

const videoBytes = Buffer.from("synthetic-export-mp4-bytes", "latin1");
const captionBytes = Buffer.from("WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nHook caption\n", "utf8");

/**
 * One app on the memory store whose cut calls are recorded before the store
 * answers with the example fixtures, so every assertion compares the exact
 * arguments a route passed with the envelope it returned.
 */
async function harness() {
  const app = await createApp();
  await app.init();
  const store = app.get(TOPIC_STORE);
  const calls = [];
  const defaults = {
    readCutReview: async () => undecided,
    decideCut: async () => approved,
    exportCut: async (_topicId, _revisionId, _jobId, kind) =>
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

/**
 * Every request shape a review read, decision write or export must refuse
 * before the store is touched: malformed path ids, unknown or missing status,
 * extra keys, approval carrying feedback, feedback missing either field, blank
 * and over-long notes, and unusable positions.
 */
function invalidReviewRequests() {
  const oneThousandNote = "🙂".repeat(501);
  return [
    // Malformed path ids on every route.
    ["GET", `/topics/bad/outputs/Video/revisions/${R}/previews/${J}/review`, undefined],
    ["GET", `/topics/${H_UPPER}/outputs/Video/revisions/${R}/previews/${J}/review`, undefined],
    // A UUID whose version nibble and variant nibble are both impossible.
    [
      "GET",
      base("11111111-1111-0111-8111-111111111111", R, J) + "/review",
      undefined,
    ],
    ["GET", base(T, R, "33333333-3333-4333-c333-333333333333") + "/review", undefined],
    ["GET", base(T, "bad", J) + "/review", undefined],
    ["GET", base(T, H_UPPER, J) + "/review", undefined],
    ["GET", base(T, R, "bad") + "/review", undefined],
    ["GET", base(T, R, H_UPPER) + "/review", undefined],
    ["POST", base("bad", R, J) + "/review", APPROVAL],
    ["POST", base(T, "bad", J) + "/review", APPROVAL],
    ["POST", base(T, H_UPPER, J) + "/review", APPROVAL],
    ["POST", base(T, R, "bad") + "/review", APPROVAL],
    ["POST", base(T, R, H_UPPER) + "/review", APPROVAL],
    ["GET", base("bad", R, J) + "/export/video", undefined],
    ["GET", base(T, H_UPPER, J) + "/export/video", undefined],
    ["GET", base(T, R, "bad") + "/export/video", undefined],
    ["GET", base(T, R, H_UPPER) + "/export/video", undefined],
    ["GET", base("bad", R, J) + "/export/captions", undefined],
    ["GET", base(T, H_UPPER, J) + "/export/captions", undefined],
    ["GET", base(T, R, "bad") + "/export/captions", undefined],
    ["GET", base(T, R, H_UPPER) + "/export/captions", undefined],

    // Bodies that are not a decision object at all.
    ["POST", REVIEW, null],
    ["POST", REVIEW, []],
    ["POST", REVIEW, {}],
    ["POST", REVIEW, "Approved"],
    ["POST", REVIEW, 42],
    ["POST", REVIEW, true],

    // Missing or unknown status discriminants.
    ["POST", REVIEW, { note: "Hold the result longer", positionMs: 12340 }],
    ["POST", REVIEW, { status: "Rejected" }],
    ["POST", REVIEW, { status: "approved" }],
    ["POST", REVIEW, { status: "Approved " }],
    ["POST", REVIEW, { status: "Changes Requested", note: "Hold", positionMs: 0 }],
    ["POST", REVIEW, { status: null }],
    ["POST", REVIEW, { status: 0 }],
    ["POST", REVIEW, { status: true }],

    // Extra keys on either variant.
    ["POST", REVIEW, { ...APPROVAL, extra: true }],
    ["POST", REVIEW, { ...APPROVAL, note: "Hold the result longer" }],
    ["POST", REVIEW, { ...APPROVAL, positionMs: 0 }],
    ["POST", REVIEW, { ...APPROVAL, note: "Hold the result longer", positionMs: 12340 }],
    ["POST", REVIEW, { ...FEEDBACK, extra: true }],
    ["POST", REVIEW, { ...FEEDBACK, jobId: J }],

    // Feedback missing either field.
    ["POST", REVIEW, { status: "Changes requested" }],
    ["POST", REVIEW, { status: "Changes requested", note: "Hold the result longer" }],
    ["POST", REVIEW, { status: "Changes requested", positionMs: 12340 }],

    // Notes outside one to five hundred code points.
    ["POST", REVIEW, { status: "Changes requested", positionMs: 12340, note: "" }],
    ["POST", REVIEW, { status: "Changes requested", positionMs: 12340, note: "   " }],
    ["POST", REVIEW, { status: "Changes requested", positionMs: 12340, note: "\n\t " }],
    ["POST", REVIEW, { status: "Changes requested", positionMs: 12340, note: "a".repeat(501) }],
    ["POST", REVIEW, { status: "Changes requested", positionMs: 12340, note: `  ${"a".repeat(501)}  ` }],
    ["POST", REVIEW, { status: "Changes requested", positionMs: 12340, note: oneThousandNote }],
    ["POST", REVIEW, { status: "Changes requested", positionMs: 12340, note: null }],
    ["POST", REVIEW, { status: "Changes requested", positionMs: 12340, note: 42 }],
    ["POST", REVIEW, { status: "Changes requested", positionMs: 12340, note: ["Hold"] }],
    ["POST", REVIEW, { status: "Changes requested", positionMs: 12340, note: { text: "Hold" } }],
    // NUL and ill-formed UTF-16 cannot round-trip through PostgreSQL TEXT.
    ["POST", REVIEW, { ...FEEDBACK, note: "Hold\u0000the result longer" }],
    ["POST", REVIEW, { ...FEEDBACK, note: "\u0000" }],
    ["POST", REVIEW, { ...FEEDBACK, note: "Hold the result longer\u0000" }],
    ["POST", REVIEW, { ...FEEDBACK, note: "Hold \ud800 the result" }],
    ["POST", REVIEW, { ...FEEDBACK, note: "\udfff" }],
    ["POST", REVIEW, { ...FEEDBACK, note: "Hold the result \ud83d" }],

    // Positions that are not an integer millisecond of a signed 32-bit range.
    ["POST", REVIEW, { ...FEEDBACK, positionMs: "12340" }],
    ["POST", REVIEW, { ...FEEDBACK, positionMs: "00:00:12.340" }],
    ["POST", REVIEW, { ...FEEDBACK, positionMs: null }],
    ["POST", REVIEW, { ...FEEDBACK, positionMs: true }],
    ["POST", REVIEW, { ...FEEDBACK, positionMs: [] }],
    ["POST", REVIEW, { ...FEEDBACK, positionMs: {} }],
    ["POST", REVIEW, { ...FEEDBACK, positionMs: -1 }],
    ["POST", REVIEW, { ...FEEDBACK, positionMs: -12340 }],
    ["POST", REVIEW, { ...FEEDBACK, positionMs: 12340.5 }],
    ["POST", REVIEW, { ...FEEDBACK, positionMs: 0.1 }],
    ["POST", REVIEW, { ...FEEDBACK, positionMs: 2147483648 }],
    ["POST", REVIEW, { ...FEEDBACK, positionMs: 4294967296 }],
    ["POST", REVIEW, { ...FEEDBACK, positionMs: 1e10 }],
    [
      "POST",
      REVIEW,
      '{"status":"Changes requested","positionMs":1e400,"note":"Hold the result longer"}',
    ],
  ];
}

test("US-004 AC-1: GET /review calls readCutReview once with the three canonical path IDs", async () => {
  const h = await harness();
  try {
    const r = await h.inject("GET", REVIEW);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["content-type"].startsWith("application/json"), true);
    assert.deepEqual(r.json(), { ret: 0, data: undecided });
    assert.deepEqual(h.calls, [["readCutReview", T, R, J]]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-2: GET /review returns 200 with the exact ret 0 projection of a blocked historical ready cut", async () => {
  const h = await harness();
  try {
    h.store.readCutReview = async (...args) => {
      h.calls.push(["readCutReview", ...args]);
      return historical;
    };
    const r = await h.inject("GET", REVIEW);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: historical });
    assert.deepEqual(r.json().data, {
      topicId: T,
      revisionId: R,
      jobId: J,
      decision: { status: "Approved" },
      canDecide: false,
      canExport: false,
      blockedBy: "superseded",
    });
    assert.deepEqual(Object.keys(r.json().data).sort(), REVIEW_FIELDS);
    assert.deepEqual(h.calls, [["readCutReview", T, R, J]]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-3: POST /review for approval calls decideCut once with scoped IDs and only the Approved discriminant", async () => {
  const h = await harness();
  try {
    const r = await h.inject("POST", REVIEW, APPROVAL);
    assert.equal(r.statusCode, 201, r.body);
    assert.deepEqual(h.calls, [["decideCut", T, R, J, { status: "Approved" }]]);
    const decision = h.calls[0][4];
    assert.deepEqual(Object.keys(decision), ["status"]);
    assert.equal(decision.status, "Approved");
    assert.equal("note" in decision, false);
    assert.equal("positionMs" in decision, false);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-4: POST /review with padded feedback calls decideCut once with the trimmed note, Changes requested and unchanged positionMs", async () => {
  const h = await harness();
  try {
    const r = await h.inject("POST", REVIEW, {
      status: "Changes requested",
      positionMs: 12340,
      note: "  Hold the result longer  ",
    });
    assert.equal(r.statusCode, 201, r.body);
    assert.deepEqual(h.calls, [
      ["decideCut", T, R, J, { status: "Changes requested", note: "Hold the result longer", positionMs: 12340 }],
    ]);
    const decision = h.calls[0][4];
    assert.deepEqual(Object.keys(decision).sort(), ["note", "positionMs", "status"]);
    assert.equal(decision.note, "Hold the result longer");
    assert.equal(decision.positionMs, 12340);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-5: POST /review returns 201 with the exact ret 0 updated projection", async () => {
  const h = await harness();
  try {
    const r = await h.inject("POST", REVIEW, APPROVAL);
    assert.equal(r.statusCode, 201, r.body);
    assert.equal(r.headers["content-type"].startsWith("application/json"), true);
    assert.deepEqual(r.json(), { ret: 0, data: approved });
    assert.deepEqual(Object.keys(r.json().data).sort(), REVIEW_FIELDS);
    assert.equal(r.json().data.decision.status, "Approved");
    assert.equal(r.json().data.canDecide, false);
    assert.equal(r.json().data.canExport, true);
    assert.equal(r.json().data.blockedBy, null);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-6: review validation returns 400 for invalidPosition, malformed IDs, unknown or missing status, extra keys, approval with note, missing feedback fields, blank or 501-code-point notes and nonnumeric, negative, fractional or overflowing positions", async () => {
  const h = await harness();
  try {
    // An otherwise eligible write outside the caption timeline is the store's
    // distinct invalidPosition outcome, and it is a 400 rather than a 409.
    h.store.decideCut = async (...args) => {
      h.calls.push(["decideCut", ...args]);
      return { invalidPosition: true };
    };
    let r = await h.inject("POST", REVIEW, FEEDBACK);
    assert.equal(r.statusCode, 400, r.body);
    assert.notEqual(r.json().ret, 0);
    assert.deepEqual(h.calls, [["decideCut", T, R, J, FEEDBACK]]);
    h.calls.length = 0;

    for (const [method, url, payload] of invalidReviewRequests()) {
      r = await h.inject(method, url, payload);
      assert.equal(
        r.statusCode,
        400,
        `${method} ${url} ${JSON.stringify(payload) ?? "none"}: ${r.body.slice(0, 200)}`,
      );
      assert.notEqual(r.json().ret, 0, `${method} ${url} must not answer ret 0`);
    }
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-7: a 500-code-point emoji note reaches the store intact", async () => {
  const h = await harness();
  try {
    // Five hundred code points are a thousand UTF-16 units: the wire limit is
    // counted in code points, and nothing of the note is altered on the way.
    const note = "🙂".repeat(500);
    assert.equal([...note].length, 500);
    assert.equal(note.length, 1000);
    const r = await h.inject("POST", REVIEW, {
      status: "Changes requested",
      positionMs: 12340,
      note,
    });
    assert.equal(r.statusCode, 201, r.body);
    assert.deepEqual(h.calls, [
      ["decideCut", T, R, J, { status: "Changes requested", note, positionMs: 12340 }],
    ]);
    assert.equal(h.calls[0][4].note, note);
    assert.equal(h.calls[0][4].note.length, 1000);
  } finally {
    await h.app.close();
  }
});

test("US-004: embedded NUL and ill-formed Unicode notes are rejected before the store", async () => {
  const h = await harness();
  try {
    const unusable = [
      "Hold\u0000the result longer",
      "\u0000",
      "Hold the result longer\u0000",
      "Hold \ud800 the result",
      "\udfff",
      "Hold the result \ud83d",
      "  \ud800  ",
    ];
    for (const note of unusable) {
      const r = await h.inject("POST", REVIEW, {
        status: "Changes requested",
        positionMs: 12340,
        note,
      });
      assert.equal(r.statusCode, 400, `${JSON.stringify(note)}: ${r.body}`);
      assert.notEqual(r.json().ret, 0);
    }
    assert.deepEqual(h.calls, [], "no rejected note may reach the store");
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-8: no invalid review shape invokes the store", async () => {
  const h = await harness();
  try {
    for (const [method, url, payload] of invalidReviewRequests()) {
      const r = await h.inject(method, url, payload);
      assert.equal(
        r.statusCode,
        400,
        `${method} ${url} ${JSON.stringify(payload) ?? "none"}: ${r.body.slice(0, 200)}`,
      );
    }
    assert.deepEqual(h.calls, [], "no rejected request may reach the store");
    // The very same routes still dispatch a usable request.
    const accepted = await h.inject("POST", REVIEW, APPROVAL);
    assert.equal(accepted.statusCode, 201, accepted.body);
    assert.deepEqual(h.calls, [["decideCut", T, R, J, APPROVAL]]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-9: a missing scoped resource returns 404", async () => {
  const h = await harness();
  try {
    h.store.readCutReview = async (...args) => {
      h.calls.push(["readCutReview", ...args]);
      return null;
    };
    h.store.decideCut = async (...args) => {
      h.calls.push(["decideCut", ...args]);
      return null;
    };
    h.store.exportCut = async (...args) => {
      h.calls.push(["exportCut", ...args]);
      return null;
    };
    const missing = [
      ["GET", REVIEW, undefined],
      ["POST", REVIEW, APPROVAL],
      ["GET", VIDEO, undefined],
      ["GET", CAPTIONS, undefined],
    ];
    for (const [method, url, payload] of missing) {
      const r = await h.inject(method, url, payload);
      assert.equal(r.statusCode, 404, `${method} ${url}: ${r.body}`);
      assert.notEqual(r.json().ret, 0, `${method} ${url} must not answer ret 0`);
    }
    assert.deepEqual(h.calls, [
      ["readCutReview", T, R, J],
      ["decideCut", T, R, J, APPROVAL],
      ["exportCut", T, R, J, "video"],
      ["exportCut", T, R, J, "captions"],
    ]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-10: a conflict result maps to 409 on each operation", async () => {
  const h = await harness();
  try {
    h.store.readCutReview = async () => ({ conflict: true });
    assert.equal((await h.inject("GET", REVIEW)).statusCode, 409);
    h.store.decideCut = async () => ({ conflict: true });
    assert.equal((await h.inject("POST", REVIEW, APPROVAL)).statusCode, 409);
    h.store.exportCut = async () => ({ conflict: true });
    assert.equal((await h.inject("GET", VIDEO)).statusCode, 409);
    assert.equal((await h.inject("GET", CAPTIONS)).statusCode, 409);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-11: storage exceptions produce a sanitized 503 without the thrown secret", async () => {
  const h = await harness();
  try {
    const secret = "synthetic-secret postgres://user:pass@host/db";
    const outage = async () => {
      throw new Error(secret);
    };
    h.store.readCutReview = outage;
    h.store.decideCut = outage;
    h.store.exportCut = outage;
    const responses = [
      await h.inject("GET", REVIEW),
      await h.inject("POST", REVIEW, APPROVAL),
      await h.inject("POST", REVIEW, FEEDBACK),
      await h.inject("GET", VIDEO),
      await h.inject("GET", CAPTIONS),
    ];
    for (const r of responses) {
      assert.equal(r.statusCode, 503, r.body);
      assert.equal(r.json().ret, -503);
      assert.equal(r.body.includes("synthetic-secret"), false, "no diagnostic may reach the response");
      assert.equal(r.body.includes("postgres"), false);
      assert.equal(r.body.includes("user:pass"), false);
    }
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-12: each export GET calls exportCut once with scoped IDs and the corresponding video or captions kind", async () => {
  const h = await harness();
  try {
    const video = await h.inject("GET", VIDEO);
    assert.equal(video.statusCode, 200, video.body);
    assert.deepEqual(h.calls, [["exportCut", T, R, J, "video"]]);

    h.calls.length = 0;
    const captions = await h.inject("GET", CAPTIONS);
    assert.equal(captions.statusCode, 200, captions.body);
    assert.deepEqual(h.calls, [["exportCut", T, R, J, "captions"]]);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-13: a Range request on either export yields the full original response tuple (200, complete fixture bytes)", async () => {
  const h = await harness();
  try {
    const ranges = ["bytes=0-3", "bytes=4-", "bytes=-5", "bytes=0-999999999999999999999"];
    const expectedCalls = [];
    for (const range of ranges) {
      const video = await h.inject("GET", VIDEO, undefined, { range });
      assert.equal(video.statusCode, 200, `${range}: ${video.body.slice(0, 200)}`);
      assert.equal(video.rawPayload.equals(videoBytes), true, `${range} must serve the whole video`);
      assert.equal(video.headers["content-length"], String(videoBytes.length));
      assert.equal(video.headers["content-range"], undefined);
      expectedCalls.push(["exportCut", T, R, J, "video"]);

      const captions = await h.inject("GET", CAPTIONS, undefined, { range });
      assert.equal(captions.statusCode, 200, `${range}: ${captions.body.slice(0, 200)}`);
      assert.equal(
        captions.rawPayload.equals(captionBytes),
        true,
        `${range} must serve the whole caption document`,
      );
      assert.equal(captions.headers["content-length"], String(captionBytes.length));
      assert.equal(captions.headers["content-range"], undefined);
      expectedCalls.push(["exportCut", T, R, J, "captions"]);
    }
    assert.deepEqual(h.calls, expectedCalls, "every ranged export is one exportCut call");
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-14: each export matches the specified (Content-Type, Content-Disposition) header pair", async () => {
  const h = await harness();
  try {
    const video = await h.inject("GET", VIDEO);
    assert.equal(video.statusCode, 200, video.body);
    assert.equal(video.headers["content-type"], "video/mp4");
    assert.equal(video.headers["content-disposition"], `attachment; filename="veyra-${J}.mp4"`);
    assert.equal(video.rawPayload.equals(videoBytes), true);

    const captions = await h.inject("GET", CAPTIONS);
    assert.equal(captions.statusCode, 200, captions.body);
    assert.equal(captions.headers["content-type"], "text/vtt; charset=utf-8");
    assert.equal(captions.headers["content-disposition"], `attachment; filename="veyra-${J}.vtt"`);
    assert.equal(captions.rawPayload.equals(captionBytes), true);
  } finally {
    await h.app.close();
  }
});

test("US-004 AC-15: successful review and export responses carry Cache-Control no-store", async () => {
  const h = await harness();
  try {
    const read = await h.inject("GET", REVIEW);
    assert.equal(read.statusCode, 200, read.body);
    assert.equal(read.headers["cache-control"], "no-store");

    const write = await h.inject("POST", REVIEW, APPROVAL);
    assert.equal(write.statusCode, 201, write.body);
    assert.equal(write.headers["cache-control"], "no-store");

    const feedback = await h.inject("POST", REVIEW, FEEDBACK);
    assert.equal(feedback.statusCode, 201, feedback.body);
    assert.equal(feedback.headers["cache-control"], "no-store");

    const video = await h.inject("GET", VIDEO);
    assert.equal(video.statusCode, 200, video.body);
    assert.equal(video.headers["cache-control"], "no-store");

    const captions = await h.inject("GET", CAPTIONS);
    assert.equal(captions.statusCode, 200, captions.body);
    assert.equal(captions.headers["cache-control"], "no-store");
  } finally {
    await h.app.close();
  }
});

test("US-004: feedback positions at both ends of the signed 32-bit range reach the store", async () => {
  const h = await harness();
  try {
    for (const positionMs of [0, 2147483647]) {
      h.calls.length = 0;
      const r = await h.inject("POST", REVIEW, { ...FEEDBACK, positionMs });
      assert.equal(r.statusCode, 201, `${positionMs}: ${r.body}`);
      assert.deepEqual(h.calls, [
        ["decideCut", T, R, J, { status: "Changes requested", note: "Hold the result longer", positionMs }],
      ]);
    }
  } finally {
    await h.app.close();
  }
});

test("US-004: the cut routes round-trip review, approval and export through the memory store", async () => {
  const app = await createApp();
  try {
    await app.init();
    const store = app.get(TOPIC_STORE);
    const pair = cutPair();
    const { seed, job } = await eligibleCut(store, "HTTP cut review round trip", { pair });
    const path = base(seed.subject.id, seed.revisionId, job.id);
    const inject = (method, url, payload, headers = {}) =>
      app.getHttpAdapter().getInstance().inject({
        method,
        url,
        ...(payload === undefined
          ? {}
          : { payload: typeof payload === "string" ? payload : JSON.stringify(payload) }),
        headers: { "content-type": "application/json", ...headers },
      });

    let r = await inject("GET", `${path}/review`);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), {
      ret: 0,
      data: {
        topicId: seed.subject.id,
        revisionId: seed.revisionId,
        jobId: job.id,
        decision: null,
        canDecide: true,
        canExport: false,
        blockedBy: null,
      },
    });

    // Nothing exports while the cut is undecided.
    assert.equal((await inject("GET", `${path}/export/video`)).statusCode, 409);
    assert.equal((await inject("GET", `${path}/export/captions`)).statusCode, 409);

    // Feedback past the caption timeline is the 400 invalidPosition outcome.
    r = await inject("POST", `${path}/review`, {
      status: "Changes requested",
      positionMs: 15268,
      note: "Hold the result longer",
    });
    assert.equal(r.statusCode, 400, r.body);

    r = await inject("POST", `${path}/review`, { status: "Approved" });
    assert.equal(r.statusCode, 201, r.body);
    assert.deepEqual(r.json(), {
      ret: 0,
      data: {
        topicId: seed.subject.id,
        revisionId: seed.revisionId,
        jobId: job.id,
        decision: { status: "Approved" },
        canDecide: false,
        canExport: true,
        blockedBy: null,
      },
    });

    // A second decision on the same job conflicts.
    r = await inject("POST", `${path}/review`, {
      status: "Changes requested",
      positionMs: 12340,
      note: "Hold the result longer",
    });
    assert.equal(r.statusCode, 409, r.body);

    r = await inject("GET", `${path}/export/video`, undefined, { range: "bytes=0-3" });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["content-type"], "video/mp4");
    assert.equal(r.headers["content-disposition"], `attachment; filename="veyra-${job.id}.mp4"`);
    assert.equal(r.rawPayload.equals(pair.mp4Bytes), true);

    r = await inject("GET", `${path}/export/captions`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["content-disposition"], `attachment; filename="veyra-${job.id}.vtt"`);
    assert.equal(r.rawPayload.equals(pair.vttBytes), true);

    // A queued job that has not finished is not a ready cut.
    const queued = await queueCut(store, seed, { kind: "silent" });
    const waiting = base(seed.subject.id, seed.revisionId, queued.id);
    assert.equal((await inject("GET", `${waiting}/review`)).statusCode, 409);
    assert.equal(
      (await inject("POST", `${waiting}/review`, { status: "Approved" })).statusCode,
      409,
    );
  } finally {
    await app.close();
  }
});
