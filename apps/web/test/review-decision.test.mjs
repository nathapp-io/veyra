// US-002 — submit one exact decision on one pinned review target.
// Every scenario drives submitDecision with synthetic fixed-API responses
// through an injected transport, so no listener, port or real API is needed.
import test from "node:test";
import assert from "node:assert/strict";
import { API_ORIGIN, MAX_POSITION_MS, ReviewError } from "../review/target.mjs";
import { createSubmitter, submitDecision } from "../review/decision.mjs";

const TOPIC = "11111111-1111-4111-8111-111111111111";
const OTHER_TOPIC = "11111111-1111-4111-8111-111111111112";
const REV = "22222222-2222-4222-8222-222222222222";
const OTHER_REV = "22222222-2222-4222-8222-222222222223";
const JOB = "33333333-3333-4333-8333-333333333333";
const OTHER_JOB = "33333333-3333-4333-8333-333333333334";
const SNAP = "44444444-4444-4444-8444-444444444444";

const postTarget = () => ({ kind: "Post", topicId: TOPIC, revisionId: REV });
const cutTarget = () => ({ kind: "Video", topicId: TOPIC, revisionId: REV, jobId: JOB });

const revisionsUrl = (kind, topicId = TOPIC) =>
  `${API_ORIGIN}/topics/${topicId}/outputs/${kind}/revisions`;
const decisionsUrl = (kind = "Post", topicId = TOPIC) =>
  `${API_ORIGIN}/topics/${topicId}/outputs/${kind}/decisions`;
const reviewUrl = ({ topicId = TOPIC, revisionId = REV, jobId = JOB } = {}) =>
  `${API_ORIGIN}/topics/${topicId}/outputs/Video/revisions/${revisionId}/previews/${jobId}/review`;

// --- fixtures --------------------------------------------------------------

function revisionEntry({
  kind = "Post",
  topicId = TOPIC,
  revisionId = REV,
  snapshotId = SNAP,
  version = 2,
  text = "Saved head.",
  needsReview = false,
  editorial,
  extraRevision = {},
  extraEntry = {},
} = {}) {
  const revision = {
    id: revisionId,
    topicId,
    snapshotId,
    kind,
    version,
    text,
    ...extraRevision,
  };
  const entry = { revision, briefVersion: 1, needsReview, ...extraEntry };
  if (editorial !== undefined) entry.editorial = editorial;
  return entry;
}

function postView(entry, over = {}) {
  return { topicId: TOPIC, kind: "Post", history: [entry], choices: [], ...over };
}

function videoHead(over = {}) {
  return revisionEntry({
    kind: "Video",
    text: "Saved script",
    editorial: { status: "Approved" },
    ...over,
  });
}

function videoView(head = videoHead(), over = {}) {
  return { topicId: TOPIC, kind: "Video", history: [head], choices: [], ...over };
}

function cutReview(over = {}) {
  return {
    topicId: TOPIC,
    revisionId: REV,
    jobId: JOB,
    decision: null,
    canDecide: true,
    canExport: false,
    blockedBy: null,
    ...over,
  };
}

const confirmedApproval = (over = {}) =>
  cutReview({
    decision: { status: "Approved" },
    canDecide: false,
    canExport: true,
    ...over,
  });

const confirmedFeedback = ({ note, positionMs }, over = {}) =>
  cutReview({
    decision: { status: "Changes requested", note, positionMs },
    canDecide: false,
    canExport: false,
    ...over,
  });

// --- transport helpers -----------------------------------------------------

const envelope = (data, ret = 0) => ({ ret, data });

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const okResponse = (data, status = 200) => jsonResponse(envelope(data), status);

function fakeTransport(handler) {
  const calls = [];
  const transport = (url, init) => {
    calls.push({ url, init });
    return handler({ url, init, index: calls.length - 1 });
  };
  return { transport, calls };
}

const submitterWith = (transport, options = {}) =>
  createSubmitter({ transport, ...options });

async function expectFailure(promise, status) {
  let caught;
  await assert.rejects(promise, (error) => {
    caught = error;
    assert.ok(error instanceof ReviewError, "expected a ReviewError");
    assert.equal(error.status, status);
    assert.equal(typeof error.message, "string");
    assert.ok(error.message.length > 0);
    return true;
  });
  return caught;
}

/** One Post decision API: the single pinned decisions route answers. */
function postApi(response) {
  const fake = fakeTransport(() =>
    typeof response === "function" ? response() : response,
  );
  return { ...fake, submit: submitterWith(fake.transport) };
}

/** One Video decision API: the pinned revisions read, then the review write. */
function cutApi({ head = videoHead(), view, confirmed, read, write } = {}) {
  const pinnedView = view ?? videoView(head);
  const review = confirmed ?? confirmedApproval();
  const fake = fakeTransport(({ url, init }) => {
    if (init.method === "GET" && url === revisionsUrl("Video")) {
      return read ? read(pinnedView) : okResponse(pinnedView);
    }
    if (init.method === "POST" && url === reviewUrl()) {
      return write ? write(review) : okResponse(review, 201);
    }
    return jsonResponse(envelope("UNEXPECTED SECRET ROUTE", -9), 500);
  });
  return { ...fake, submit: submitterWith(fake.transport) };
}

// --- AC-1 ------------------------------------------------------------------

test("AC-1: Post approval posts only revisionId and Approved and returns the confirmed head", async () => {
  const entry = revisionEntry({ editorial: { status: "Approved" } });
  const api = postApi(okResponse(postView(entry), 201));
  const result = await api.submit(postTarget(), { status: "Approved" });
  assert.equal(api.calls.length, 1);
  const call = api.calls[0];
  assert.equal(call.url, decisionsUrl("Post"));
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.redirect, "manual");
  assert.deepEqual(Object.keys(call.init.headers), ["content-type"]);
  assert.equal(call.init.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(call.init.body), {
    revisionId: REV,
    status: "Approved",
  });
  assert.deepEqual(Object.keys(JSON.parse(call.init.body)).sort(), [
    "revisionId",
    "status",
  ]);
  assert.deepEqual(result, {
    kind: "Post",
    topicId: TOPIC,
    revisionId: REV,
    version: 2,
    text: "Saved head.",
    editorial: { status: "Approved" },
    canDecide: false,
    blockedBy: null,
  });
  assert.equal(Object.isFrozen(result), true);
  assert.deepEqual(Object.keys(result).sort(), [
    "blockedBy",
    "canDecide",
    "editorial",
    "kind",
    "revisionId",
    "text",
    "topicId",
    "version",
  ]);
});

test("AC-1: the exported default submitDecision uses the plain function seam", () => {
  assert.equal(typeof submitDecision, "function");
});

// --- AC-2 ------------------------------------------------------------------

test("AC-2: Post feedback forwards the trimmed note on the pinned revision", async () => {
  const entry = revisionEntry({
    editorial: { status: "Changes requested", note: "Show the sample size." },
  });
  const api = postApi(okResponse(postView(entry), 201));
  const result = await api.submit(postTarget(), {
    status: "Changes requested",
    note: "  Show the sample size.\n ",
  });
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].url, decisionsUrl("Post"));
  assert.deepEqual(JSON.parse(api.calls[0].init.body), {
    revisionId: REV,
    status: "Changes requested",
    note: "Show the sample size.",
  });
  assert.deepEqual(result.editorial, {
    status: "Changes requested",
    note: "Show the sample size.",
  });
  assert.equal(result.canDecide, false);
  assert.equal(result.blockedBy, null);
});

test("AC-2: a 201 editorial outcome that does not match the submission fails 503", async () => {
  const approved = postApi(okResponse(postView(revisionEntry({
    editorial: { status: "Approved" },
  })), 201));
  await expectFailure(
    approved.submit(postTarget(), {
      status: "Changes requested",
      note: "Show the sample size.",
    }),
    503,
  );

  const otherNote = postApi(okResponse(postView(revisionEntry({
    editorial: { status: "Changes requested", note: "A different SECRET note" },
  })), 201));
  const error = await expectFailure(
    otherNote.submit(postTarget(), {
      status: "Changes requested",
      note: "Show the sample size.",
    }),
    503,
  );
  assert.equal(error.message.includes("SECRET"), false);
});

// --- AC-3 ------------------------------------------------------------------

test("AC-3: Post feedback accepts exactly 500 raw code points including astral characters", async () => {
  const note = "\u{1F600}".repeat(500);
  assert.equal(Array.from(note).length, 500);
  assert.equal(note.length, 1000);
  const entry = revisionEntry({
    editorial: { status: "Changes requested", note },
  });
  const api = postApi(okResponse(postView(entry), 201));
  const result = await api.submit(postTarget(), {
    status: "Changes requested",
    note,
  });
  assert.equal(JSON.parse(api.calls[0].init.body).note, note);
  assert.equal(result.editorial.note, note);
});

test("AC-3: Post feedback counts raw code points before trimming", async () => {
  const trimmed = "a".repeat(498);
  const note = ` ${trimmed} `;
  assert.equal(Array.from(note).length, 500);
  const entry = revisionEntry({
    editorial: { status: "Changes requested", note: trimmed },
  });
  const api = postApi(okResponse(postView(entry), 201));
  const result = await api.submit(postTarget(), {
    status: "Changes requested",
    note,
  });
  assert.deepEqual(JSON.parse(api.calls[0].init.body), {
    revisionId: REV,
    status: "Changes requested",
    note: trimmed,
  });
  assert.equal(result.editorial.note, trimmed);
});

test("AC-3: Post feedback rejects 501 raw code points even with surrounding spaces", async () => {
  const notes = [
    "a".repeat(501),
    `  ${"a".repeat(501)}  `,
    ` ${"\u{1F600}".repeat(501)} `,
    // 502 raw code points whose trimmed text is 500: the raw count decides.
    ` ${"a".repeat(500)} `,
  ];
  for (const note of notes) {
    const api = postApi(okResponse(postView(revisionEntry({
      editorial: { status: "Changes requested", note: "unused" },
    })), 201));
    await expectFailure(
      api.submit(postTarget(), { status: "Changes requested", note }),
      400,
    );
    assert.equal(api.calls.length, 0, `${Array.from(note).length} raw points`);
  }
});

// --- AC-7 (Post) -----------------------------------------------------------

test("AC-7: Post feedback refuses blank, NUL-bearing or ill-formed notes before transport", async () => {
  const notes = [
    "",
    "   ",
    "\t\n\r ",
    "a\0b",
    "\0",
    "bad \uD800 surrogate",
    "\uDC00bad",
  ];
  for (const note of notes) {
    const api = postApi(okResponse(postView(revisionEntry({
      editorial: { status: "Changes requested", note: "unused" },
    })), 201));
    await expectFailure(
      api.submit(postTarget(), { status: "Changes requested", note }),
      400,
    );
    assert.equal(api.calls.length, 0, JSON.stringify(note));
  }
});

// --- AC-8 (Post) -----------------------------------------------------------

test("AC-8: invalid Post decision bodies produce 400 with zero upstream writes", async () => {
  const cases = [
    ["array body", [{ status: "Approved" }]],
    ["empty array", []],
    ["null body", null],
    ["string body", "Approved"],
    ["number body", 3],
    ["In review", { status: "In review" }],
    ["unknown status", { status: "Draft" }],
    ["rejected status", { status: "Rejected" }],
    ["empty object", {}],
    ["approval with note", { status: "Approved", note: "Tighten it" }],
    ["approval with empty note", { status: "Approved", note: "" }],
    ["approval extra key", { status: "Approved", extra: true }],
    ["approval caller revision", { status: "Approved", revisionId: REV }],
    ["approval caller topic", { status: "Approved", topicId: TOPIC }],
    [
      "feedback caller revision",
      { status: "Changes requested", note: "Hold", revisionId: REV },
    ],
    [
      "feedback caller job",
      {
        status: "Changes requested",
        note: "Hold",
        jobId: JOB,
      },
    ],
    [
      "Post feedback with timestamp",
      { status: "Changes requested", note: "Hold", positionMs: 1000 },
    ],
    [
      "Post feedback with extra key",
      { status: "Changes requested", note: "Hold", extra: true },
    ],
    ["feedback missing note", { status: "Changes requested" }],
    ["feedback numeric note", { status: "Changes requested", note: 7 }],
    ["approval with null note", { status: "Approved", note: null }],
  ];
  for (const [label, body] of cases) {
    const api = postApi(okResponse(postView(revisionEntry({
      editorial: { status: "Approved" },
    })), 201));
    await expectFailure(api.submit(postTarget(), body), 400);
    assert.equal(api.calls.length, 0, label);
  }
});

// --- AC-10 (Post) ----------------------------------------------------------

test("AC-10: inconsistent Post 201 acknowledgements produce sanitized 503", async () => {
  const cases = [
    ["other view topic", postView(revisionEntry({ editorial: { status: "Approved" } }), { topicId: OTHER_TOPIC })],
    [
      "other view kind",
      { topicId: TOPIC, kind: "Video", history: [revisionEntry({ editorial: { status: "Approved" } })], choices: [] },
    ],
    [
      "other head revision",
      postView(revisionEntry({ revisionId: OTHER_REV, text: "Replacement SECRET", editorial: { status: "Approved" } })),
    ],
    [
      "other head revision topic",
      postView(revisionEntry({ topicId: OTHER_TOPIC, text: "SECRET", editorial: { status: "Approved" } })),
    ],
    [
      "other head revision kind",
      postView(revisionEntry({ kind: "Video", text: "SECRET", editorial: { status: "Approved" } })),
    ],
    [
      "malformed head revision id",
      postView(revisionEntry({ revisionId: "nope", editorial: { status: "Approved" } })),
    ],
    ["empty history", postView(undefined, { history: [] })],
    ["history not an array", postView(undefined, { history: "SECRET" })],
    ["malformed view", null],
    ["array view", []],
    ["malformed head text", postView(revisionEntry({ text: "", editorial: { status: "Approved" } }))],
    ["absent editorial", postView(revisionEntry())],
    [
      "other editorial status",
      postView(revisionEntry({ editorial: { status: "Changes requested", note: "SECRET" } })),
    ],
    [
      "malformed editorial",
      postView(revisionEntry({ editorial: { status: "SECRET" } })),
    ],
    [
      "invalid version",
      postView(revisionEntry({ version: 0, editorial: { status: "Approved" } })),
    ],
  ];
  for (const [label, data] of cases) {
    const api = postApi(jsonResponse(envelope(data), 201));
    const error = await expectFailure(
      api.submit(postTarget(), { status: "Approved" }),
      503,
    );
    assert.equal(api.calls.length, 1, label);
    assert.equal(error.message.includes("SECRET"), false, label);
  }
});

test("AC-10: a Post 201 whose editorial note differs from the submitted note fails 503", async () => {
  for (const editorial of [
    { status: "Changes requested", note: "Other SECRET note" },
    { status: "Changes requested" },
  ]) {
    const api = postApi(
      jsonResponse(envelope(postView(revisionEntry({ editorial }))), 201),
    );
    const error = await expectFailure(
      api.submit(postTarget(), {
        status: "Changes requested",
        note: "Show the sample size.",
      }),
      503,
    );
    assert.equal(error.message.includes("SECRET"), false);
  }
});

// --- AC-11 (Post) ----------------------------------------------------------

test("AC-11: an unexpected success code or nonzero result fails acknowledgement", async () => {
  const data = postView(revisionEntry({ editorial: { status: "Approved" } }));
  const responses = [
    ["200 instead of 201", okResponse(data, 200)],
    ["202 instead of 201", okResponse(data, 202)],
    ["204 with no body", new Response(null, { status: 204 })],
    ["500 upstream", jsonResponse(envelope("SECRET", -500), 500)],
    ["nonzero ret", jsonResponse({ ret: 1, data }, 201)],
    ["negative ret", jsonResponse({ ret: -1, data }, 201)],
    ["string ret", jsonResponse({ ret: "0", data }, 201)],
    ["missing ret", jsonResponse({ data }, 201)],
    ["missing data", jsonResponse({ ret: 0 }, 201)],
    ["null data", jsonResponse(envelope(null), 201)],
    ["array data", jsonResponse(envelope([]), 201)],
    ["non-JSON 201", new Response("SECRET text", { status: 201 })],
  ];
  for (const [label, response] of responses) {
    const api = postApi(response);
    const error = await expectFailure(
      api.submit(postTarget(), { status: "Approved" }),
      503,
    );
    assert.equal(api.calls.length, 1, label);
    assert.equal(error.message.includes("SECRET"), false, label);
  }
});

// --- AC-12 (Post) ----------------------------------------------------------

test("AC-12: Post upstream 400, 404 and 409 return sanitized matching failures", async () => {
  for (const status of [400, 404, 409]) {
    const api = postApi(
      jsonResponse(envelope("TOP SECRET UPSTREAM BODY", -status), status),
    );
    const error = await expectFailure(
      api.submit(postTarget(), { status: "Approved" }),
      status,
    );
    assert.equal(api.calls.length, 1, String(status));
    assert.equal(error.message.includes("SECRET"), false);
    assert.equal(JSON.stringify(error).includes("SECRET"), false);
  }
});

// --- AC-13 (Post) ----------------------------------------------------------

test("AC-13: a Post redirect yields 503 with exactly one attempt", async () => {
  const api = postApi(
    new Response("TOP SECRET REDIRECT BODY", {
      status: 302,
      headers: { location: "http://127.0.0.1:9999/elsewhere" },
    }),
  );
  const error = await expectFailure(
    api.submit(postTarget(), { status: "Approved" }),
    503,
  );
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].url, decisionsUrl("Post"));
  assert.equal(api.calls[0].init.redirect, "manual");
  assert.equal(error.message.includes("SECRET"), false);
});

test("AC-13: a Post disconnect after send yields 503 with exactly one attempt", async () => {
  const reset = postApi(() => {
    throw new Error("socket hang up SECRET");
  });
  const resetError = await expectFailure(
    reset.submit(postTarget(), { status: "Approved" }),
    503,
  );
  assert.equal(reset.calls.length, 1);
  assert.equal(resetError.message.includes("SECRET"), false);

  const cutBody = postApi({
    status: 201,
    text: () => Promise.reject(new Error("terminated SECRET")),
  });
  const bodyError = await expectFailure(
    cutBody.submit(postTarget(), { status: "Approved" }),
    503,
  );
  assert.equal(cutBody.calls.length, 1);
  assert.equal(bodyError.message.includes("SECRET"), false);
});

test("AC-13: a Post timeout aborts the write and yields 503 with exactly one attempt", { timeout: 2000 }, async () => {
  let aborted = false;
  const fake = fakeTransport(({ init }) => {
    init.signal.addEventListener("abort", () => {
      aborted = true;
    });
    return new Promise(() => {});
  });
  const started = Date.now();
  const error = await expectFailure(
    submitterWith(fake.transport, { timeoutMs: 25 })(
      postTarget(),
      { status: "Approved" },
    ),
    503,
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 15, `timeout waited ${elapsed}ms`);
  assert.equal(fake.calls.length, 1);
  assert.equal(aborted, true);
  assert.equal(error.message.includes("timeout"), false);
});

// --- AC-4 ------------------------------------------------------------------

test("AC-4: cut approval posts only Approved to the pinned job review URL", async () => {
  const api = cutApi({ head: videoHead({ version: 3 }) });
  const result = await api.submit(cutTarget(), { status: "Approved" });
  assert.deepEqual(
    api.calls.map((call) => `${call.init.method} ${call.url}`),
    [`GET ${revisionsUrl("Video")}`, `POST ${reviewUrl()}`],
  );
  assert.equal(api.calls[0].init.body, undefined);
  assert.equal(api.calls[0].init.headers, undefined);
  const write = api.calls[1];
  assert.equal(write.init.redirect, "manual");
  assert.deepEqual(Object.keys(write.init.headers), ["content-type"]);
  assert.equal(write.init.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(write.init.body), { status: "Approved" });
  assert.deepEqual(Object.keys(JSON.parse(write.init.body)), ["status"]);
  assert.deepEqual(result, {
    kind: "Video",
    topicId: TOPIC,
    revisionId: REV,
    version: 3,
    jobId: JOB,
    scriptStatus: "Approved",
    decision: { status: "Approved" },
    canDecide: false,
    blockedBy: null,
  });
  assert.equal(Object.isFrozen(result), true);
});

test("AC-4: a cut 201 naming another job or decision fails 503", async () => {
  const otherJob = cutApi({
    confirmed: confirmedApproval({ jobId: OTHER_JOB }),
  });
  await expectFailure(otherJob.submit(cutTarget(), { status: "Approved" }), 503);
  assert.deepEqual(
    otherJob.calls.map((call) => call.init.method),
    ["GET", "POST"],
  );

  const otherDecision = cutApi({
    confirmed: confirmedFeedback({ note: "SECRET note", positionMs: 0 }),
  });
  await expectFailure(
    otherDecision.submit(cutTarget(), { status: "Approved" }),
    503,
  );
  assert.deepEqual(
    otherDecision.calls.map((call) => call.init.method),
    ["GET", "POST"],
  );
});

// --- AC-5 ------------------------------------------------------------------

test("AC-5: cut feedback forwards trimmed text and the exact integer position", async () => {
  for (const positionMs of [0, 12340, MAX_POSITION_MS]) {
    const api = cutApi({
      confirmed: confirmedFeedback({ note: "Hold the result", positionMs }),
    });
    const result = await api.submit(cutTarget(), {
      status: "Changes requested",
      note: "  Hold the result\n ",
      positionMs,
    });
    assert.deepEqual(JSON.parse(api.calls[1].init.body), {
      status: "Changes requested",
      note: "Hold the result",
      positionMs,
    });
    assert.deepEqual(result.decision, {
      status: "Changes requested",
      note: "Hold the result",
      positionMs,
    });
    assert.equal(result.canDecide, false);
    assert.equal(result.blockedBy, null);
  }
});

test("AC-5: cut notes count code points after trimming", async () => {
  const note = "\u{1F600}".repeat(500);
  assert.equal(Array.from(note).length, 500);
  const api = cutApi({ confirmed: confirmedFeedback({ note, positionMs: 0 }) });
  const result = await api.submit(cutTarget(), {
    status: "Changes requested",
    note: `  ${note} \n`,
    positionMs: 0,
  });
  assert.equal(JSON.parse(api.calls[1].init.body).note, note);
  assert.equal(result.decision.note, note);
});

test("AC-5: cut feedback accepts a one-code-point note", async () => {
  const api = cutApi({
    confirmed: confirmedFeedback({ note: "x", positionMs: 0 }),
  });
  const result = await api.submit(cutTarget(), {
    status: "Changes requested",
    note: " x ",
    positionMs: 0,
  });
  assert.equal(JSON.parse(api.calls[1].init.body).note, "x");
  assert.deepEqual(result.decision, {
    status: "Changes requested",
    note: "x",
    positionMs: 0,
  });
});

// --- AC-6 ------------------------------------------------------------------

test("AC-6: cut feedback rejects malformed positions and overlong notes before transport", async () => {
  const cases = [
    ["missing position", { status: "Changes requested", note: "Hold" }],
    [
      "fractional position",
      { status: "Changes requested", note: "Hold", positionMs: 12340.5 },
    ],
    [
      "negative position",
      { status: "Changes requested", note: "Hold", positionMs: -1 },
    ],
    [
      "string position",
      { status: "Changes requested", note: "Hold", positionMs: "12340" },
    ],
    [
      "larger position",
      {
        status: "Changes requested",
        note: "Hold",
        positionMs: MAX_POSITION_MS + 1,
      },
    ],
    [
      "null position",
      { status: "Changes requested", note: "Hold", positionMs: null },
    ],
    [
      "boolean position",
      { status: "Changes requested", note: "Hold", positionMs: true },
    ],
    [
      "huge position",
      { status: "Changes requested", note: "Hold", positionMs: 1e21 },
    ],
    [
      "overlong trimmed note",
      {
        status: "Changes requested",
        note: `  ${"a".repeat(501)}  `,
        positionMs: 0,
      },
    ],
    [
      "overlong astral trimmed note",
      {
        status: "Changes requested",
        note: "\u{1F600}".repeat(501),
        positionMs: 0,
      },
    ],
  ];
  for (const [label, body] of cases) {
    const api = cutApi();
    await expectFailure(api.submit(cutTarget(), body), 400);
    assert.equal(api.calls.length, 0, label);
  }
});

// --- AC-7 (cut) ------------------------------------------------------------

test("AC-7: cut feedback refuses blank, NUL-bearing or ill-formed notes before transport", async () => {
  const notes = ["", "   ", "\t\n\r ", "a\0b", "\0", "bad \uD800 surrogate", "\uDC00"];
  for (const note of notes) {
    const api = cutApi();
    await expectFailure(
      api.submit(cutTarget(), {
        status: "Changes requested",
        note,
        positionMs: 1000,
      }),
      400,
    );
    assert.equal(api.calls.length, 0, JSON.stringify(note));
  }
});

// --- AC-8 (cut) ------------------------------------------------------------

test("AC-8: invalid cut decision bodies produce 400 with zero upstream writes", async () => {
  const cases = [
    ["array body", [{ status: "Approved" }]],
    ["empty array", []],
    ["null body", null],
    ["string body", "Approved"],
    ["number body", 0],
    ["In review", { status: "In review" }],
    ["In review with note", { status: "In review", note: "Hold" }],
    ["unknown status", { status: "Draft" }],
    ["rejected status", { status: "Rejected" }],
    ["empty object", {}],
    ["approval with note", { status: "Approved", note: "Tighten it" }],
    ["approval with position", { status: "Approved", positionMs: 0 }],
    ["approval with null position", { status: "Approved", positionMs: null }],
    ["approval extra key", { status: "Approved", extra: true }],
    ["approval caller revision", { status: "Approved", revisionId: REV }],
    ["approval caller job", { status: "Approved", jobId: JOB }],
    ["approval caller topic", { status: "Approved", topicId: TOPIC }],
    [
      "feedback caller revision",
      {
        status: "Changes requested",
        note: "Hold",
        positionMs: 0,
        revisionId: REV,
      },
    ],
    [
      "feedback caller job",
      { status: "Changes requested", note: "Hold", positionMs: 0, jobId: JOB },
    ],
    [
      "feedback extra key",
      { status: "Changes requested", note: "Hold", positionMs: 0, extra: true },
    ],
    ["feedback missing note", { status: "Changes requested", positionMs: 0 }],
    [
      "feedback numeric note",
      { status: "Changes requested", note: 7, positionMs: 0 },
    ],
  ];
  for (const [label, body] of cases) {
    const api = cutApi();
    await expectFailure(api.submit(cutTarget(), body), 400);
    assert.equal(api.calls.length, 0, label);
  }
});

// --- AC-9 ------------------------------------------------------------------

test("AC-9: a successful cut response retains the verified version and script status", async () => {
  const head = videoHead({
    version: 7,
    text: "Script copy SECRET",
    extraRevision: { lease: "SECRET" },
    extraEntry: { private: "SECRET" },
  });
  const api = cutApi({
    head,
    confirmed: confirmedApproval({ extra: "SECRET", artifacts: ["SECRET"] }),
  });
  const result = await api.submit(cutTarget(), { status: "Approved" });
  assert.deepEqual(Object.keys(result).sort(), [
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
  assert.equal(result.version, 7);
  assert.equal(result.scriptStatus, "Approved");
  assert.equal(result.jobId, JOB);
  assert.deepEqual(result.decision, { status: "Approved" });
  assert.deepEqual(Object.keys(result.decision), ["status"]);
  assert.equal("canExport" in result, false);
  assert.equal("text" in result, false);
  assert.equal(JSON.stringify(result).includes("SECRET"), false);
  assert.equal(Object.isFrozen(result), true);
});

test("AC-9: a cut decision on an unapproved script retains that script status", async () => {
  const cases = [
    [{ status: "In review" }, "In review"],
    [{ status: "Changes requested", note: "Trim the ending" }, "Changes requested"],
    [undefined, "Draft"],
  ];
  for (const [editorial, scriptStatus] of cases) {
    const api = cutApi({
      head: videoHead({ version: 4, editorial }),
      confirmed: confirmedFeedback(
        { note: "Hold", positionMs: 500 },
        { blockedBy: "script" },
      ),
    });
    const result = await api.submit(cutTarget(), {
      status: "Changes requested",
      note: "Hold",
      positionMs: 500,
    });
    assert.equal(result.version, 4, scriptStatus);
    assert.equal(result.scriptStatus, scriptStatus);
    assert.equal(result.blockedBy, "script");
    assert.equal(result.canDecide, false);
    assert.deepEqual(result.decision, {
      status: "Changes requested",
      note: "Hold",
      positionMs: 500,
    });
  }
});

// --- AC-10 (cut) -----------------------------------------------------------

test("AC-10: inconsistent cut 201 acknowledgements produce sanitized 503", async () => {
  const feedback = (note, positionMs) =>
    confirmedFeedback({ note, positionMs });

  const cases = [
    ["other topic", confirmedApproval({ topicId: OTHER_TOPIC })],
    ["malformed topic", confirmedApproval({ topicId: "nope" })],
    ["other revision", confirmedApproval({ revisionId: OTHER_REV })],
    ["malformed revision", confirmedApproval({ revisionId: "nope" })],
    ["other job", confirmedApproval({ jobId: OTHER_JOB })],
    ["malformed job", confirmedApproval({ jobId: "nope" })],
    [
      "unknown decision status",
      cutReview({
        decision: { status: "In review" },
        canDecide: false,
        canExport: false,
      }),
    ],
    [
      "malformed decision",
      cutReview({ decision: "SECRET", canDecide: false, canExport: false }),
    ],
    ["other decision status", feedback("SECRET note", 0)],
    [
      "feedback with missing position",
      cutReview({
        decision: { status: "Changes requested", note: "Hold" },
        canDecide: false,
        canExport: false,
      }),
    ],
    [
      "other recorded position",
      feedback("SECRET note", 1),
    ],
    ["unknown blocker", confirmedApproval({ blockedBy: "bogus" })],
    ["decidable while decided", confirmedApproval({ canDecide: true })],
    ["not exportable while approved", confirmedApproval({ canExport: false })],
    [
      "exportable while blocked",
      confirmedApproval({
        blockedBy: "archived",
        canDecide: false,
        canExport: true,
      }),
    ],
    [
      "decidable while blocked",
      confirmedApproval({
        blockedBy: "archived",
        canDecide: true,
        canExport: false,
      }),
    ],
    [
      "exportable on feedback",
      confirmedFeedback({ note: "Hold", positionMs: 0 }, { canExport: true }),
    ],
    [
      "decidable on feedback",
      confirmedFeedback({ note: "Hold", positionMs: 0 }, { canDecide: true }),
    ],
    [
      "missing decision",
      cutReview({ decision: null, canDecide: true, canExport: false }),
    ],
    ["malformed acknowledgement", null],
    ["array acknowledgement", []],
  ];
  for (const [label, data] of cases) {
    const api = cutApi({ write: () => jsonResponse(envelope(data), 201) });
    const error = await expectFailure(
      api.submit(cutTarget(), { status: "Approved" }),
      503,
    );
    assert.equal(
      api.calls.filter((call) => call.init.method === "POST").length,
      1,
      label,
    );
    assert.equal(error.message.includes("SECRET"), false, label);
  }
});

test("AC-10: a cut feedback 201 with another note or position fails 503", async () => {
  for (const confirmed of [
    confirmedFeedback({ note: "Other SECRET note", positionMs: 500 }),
    confirmedFeedback({ note: "Hold", positionMs: 501 }),
  ]) {
    const api = cutApi({ confirmed });
    const error = await expectFailure(
      api.submit(cutTarget(), {
        status: "Changes requested",
        note: "Hold",
        positionMs: 500,
      }),
      503,
    );
    assert.deepEqual(
      api.calls.map((call) => call.init.method),
      ["GET", "POST"],
    );
    assert.equal(error.message.includes("SECRET"), false);
  }
});

test("AC-10: a cut 201 claiming eligibility the pinned head forbids fails 503", async () => {
  const flaggedHead = cutApi({
    head: videoHead({ needsReview: true }),
    confirmed: confirmedApproval(),
  });
  await expectFailure(
    flaggedHead.submit(cutTarget(), { status: "Approved" }),
    503,
  );
  assert.deepEqual(
    flaggedHead.calls.map((call) => call.init.method),
    ["GET", "POST"],
  );

  const unapprovedScript = cutApi({
    head: videoHead({ editorial: { status: "In review" } }),
    confirmed: confirmedApproval(),
  });
  await expectFailure(
    unapprovedScript.submit(cutTarget(), { status: "Approved" }),
    503,
  );
  assert.deepEqual(
    unapprovedScript.calls.map((call) => call.init.method),
    ["GET", "POST"],
  );

  const blockedApproval = cutApi({
    head: videoHead({ needsReview: true }),
    confirmed: confirmedApproval({ blockedBy: "archived" }),
  });
  await expectFailure(
    blockedApproval.submit(cutTarget(), { status: "Approved" }),
    503,
  );
  assert.deepEqual(
    blockedApproval.calls.map((call) => call.init.method),
    ["GET", "POST"],
  );
});

// --- AC-11 (cut) -----------------------------------------------------------

test("AC-11: a cut acknowledgement with an unexpected code or nonzero result fails", async () => {
  const responses = [
    ["200 instead of 201", okResponse(confirmedApproval(), 200)],
    ["202 instead of 201", okResponse(confirmedApproval(), 202)],
    ["204 with no body", new Response(null, { status: 204 })],
    [
      "nonzero ret",
      jsonResponse({ ret: 1, data: confirmedApproval() }, 201),
    ],
    [
      "string ret",
      jsonResponse({ ret: "0", data: confirmedApproval() }, 201),
    ],
    ["missing data", jsonResponse({ ret: 0 }, 201)],
    ["non-JSON 201", new Response("SECRET text", { status: 201 })],
    ["500 upstream", jsonResponse(envelope("SECRET", -500), 500)],
  ];
  for (const [label, response] of responses) {
    const api = cutApi({ write: () => response });
    const error = await expectFailure(
      api.submit(cutTarget(), { status: "Approved" }),
      503,
    );
    assert.equal(
      api.calls.filter((call) => call.init.method === "POST").length,
      1,
      label,
    );
    assert.equal(error.message.includes("SECRET"), false, label);
  }
});

// --- AC-12 (cut) -----------------------------------------------------------

test("AC-12: a rejected cut write keeps its 400, 404 or 409 without retrying", async () => {
  for (const status of [400, 404, 409]) {
    const api = cutApi({
      write: () =>
        jsonResponse(envelope("TOP SECRET UPSTREAM BODY", -status), status),
    });
    const error = await expectFailure(
      api.submit(cutTarget(), {
        status: "Changes requested",
        note: "Hold",
        positionMs: 200000,
      }),
      status,
    );
    assert.equal(
      api.calls.filter((call) => call.init.method === "POST").length,
      1,
      String(status),
    );
    assert.equal(error.message.includes("SECRET"), false);
    assert.equal(JSON.stringify(error).includes("SECRET"), false);
  }
});

test("AC-12: a rejected cut pinned read keeps its 400, 404 or 409 without any write", async () => {
  for (const status of [400, 404, 409]) {
    const api = cutApi({
      read: () =>
        jsonResponse(envelope("TOP SECRET PAGED BODY", -status), status),
    });
    const error = await expectFailure(
      api.submit(cutTarget(), { status: "Approved" }),
      status,
    );
    assert.equal(api.calls.length, 1, String(status));
    assert.equal(api.calls[0].init.method, "GET", String(status));
    assert.equal(error.message.includes("SECRET"), false);
  }
});

// --- AC-13 (cut) -----------------------------------------------------------

test("AC-13: a cut redirect yields 503 with exactly one write attempt", async () => {
  const api = cutApi({
    write: () =>
      new Response("TOP SECRET REDIRECT BODY", {
        status: 302,
        headers: { location: "http://127.0.0.1:9999/elsewhere" },
      }),
  });
  const error = await expectFailure(
    api.submit(cutTarget(), { status: "Approved" }),
    503,
  );
  assert.equal(api.calls.length, 2);
  assert.equal(api.calls[1].url, reviewUrl());
  assert.equal(api.calls[1].init.redirect, "manual");
  assert.equal(
    api.calls.filter((call) => call.init.method === "POST").length,
    1,
  );
  assert.equal(error.message.includes("SECRET"), false);
});

test("AC-13: a cut disconnect after send yields 503 with exactly one write attempt", async () => {
  const reset = cutApi({
    write: () => {
      throw new Error("socket hang up SECRET");
    },
  });
  const resetError = await expectFailure(
    reset.submit(cutTarget(), { status: "Approved" }),
    503,
  );
  assert.equal(
    reset.calls.filter((call) => call.init.method === "POST").length,
    1,
  );
  assert.equal(resetError.message.includes("SECRET"), false);

  const cutBody = cutApi({
    write: () => ({
      status: 201,
      text: () => Promise.reject(new Error("terminated SECRET")),
    }),
  });
  const bodyError = await expectFailure(
    cutBody.submit(cutTarget(), { status: "Approved" }),
    503,
  );
  assert.equal(
    cutBody.calls.filter((call) => call.init.method === "POST").length,
    1,
  );
  assert.equal(bodyError.message.includes("SECRET"), false);
});

test("AC-13: a cut timeout aborts the write and yields 503 with exactly one attempt", { timeout: 2000 }, async () => {
  let aborted = false;
  const calls = [];
  const transport = (url, init) => {
    calls.push({ url, init });
    if (init.method === "GET") return okResponse(videoView());
    init.signal.addEventListener("abort", () => {
      aborted = true;
    });
    return new Promise(() => {});
  };
  const started = Date.now();
  const error = await expectFailure(
    createSubmitter({ transport, timeoutMs: 25 })(
      cutTarget(),
      { status: "Approved" },
    ),
    503,
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 15, `timeout waited ${elapsed}ms`);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].init.method, "POST");
  assert.equal(calls[1].url, reviewUrl());
  assert.equal(aborted, true);
  assert.equal(error.message.includes("timeout"), false);
});
