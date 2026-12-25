// US-001 — read one pinned saved review target from the fixed loopback API.
// Every scenario drives readTarget with synthetic API responses through an
// injected transport, so no listener, port or real provider is needed.
import test from "node:test";
import assert from "node:assert/strict";
import {
  API_ORIGIN,
  MAX_POSITION_MS,
  READ_TIMEOUT_MS,
  ReviewError,
  createReader,
  readTarget,
} from "../review/target.mjs";

const TOPIC = "11111111-1111-4111-8111-111111111111";
const OTHER_TOPIC = "11111111-1111-4111-8111-111111111112";
const REV = "22222222-2222-4222-8222-222222222222";
const OTHER_REV = "22222222-2222-4222-8222-222222222223";
const JOB = "33333333-3333-4333-8333-333333333333";
const OTHER_JOB = "33333333-3333-4333-8333-333333333334";
const SNAP = "44444444-4444-4444-8444-444444444444";

const postTarget = () => ({ kind: "Post", topicId: TOPIC, revisionId: REV });
const cutTarget = () => ({ kind: "Video", topicId: TOPIC, revisionId: REV, jobId: JOB });
const revisionsUrl = (kind) => `${API_ORIGIN}/topics/${TOPIC}/outputs/${kind}/revisions`;
const reviewUrl = (revisionId = REV, jobId = JOB) =>
  `${API_ORIGIN}/topics/${TOPIC}/outputs/Video/revisions/${revisionId}/previews/${jobId}/review`;

function revisionEntry(over = {}) {
  const {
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
  } = over;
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

function viewOf(kind, history, over = {}) {
  return { topicId: TOPIC, kind, history, choices: [], ...over };
}

function reviewOf(over = {}) {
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

const envelope = (data, ret = 0) => ({ ret, data });

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const okResponse = (data, status = 200) => jsonResponse(envelope(data), status);

function textResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fakeTransport(handler) {
  const calls = [];
  const transport = (url, init) => {
    calls.push({ url, init });
    return handler({ url, init, index: calls.length - 1 });
  };
  return { transport, calls };
}

const readerWith = (transport, options = {}) =>
  createReader({ transport, ...options });

async function expectReviewError(promise, status) {
  let caught;
  await assert.rejects(promise, (error) => {
    caught = error;
    assert.ok(error instanceof ReviewError, "expected a ReviewError");
    assert.equal(error.name, "ReviewError");
    assert.equal(error.status, status);
    return true;
  });
  return caught;
}

/** One Post read answering the single pinned revisions URL. */
function postReader({ entry = revisionEntry(), view = viewOf("Post", [entry]) } = {}) {
  const fake = fakeTransport(() => okResponse(view));
  return { ...fake, read: readerWith(fake.transport), entry, view };
}

/** One Video read answering the revisions URL and the exact job review URL. */
function cutReader({ entry, review, reviewHandler } = {}) {
  const head = revisionEntry({
    kind: "Video",
    editorial: { status: "Approved" },
    ...(entry ?? {}),
  });
  const view = viewOf("Video", [head]);
  const cutReview = reviewOf(review);
  const fake = fakeTransport(({ url }) => {
    if (url === revisionsUrl("Video")) return okResponse(view);
    if (url === reviewUrl()) return reviewHandler ? reviewHandler(cutReview) : okResponse(cutReview);
    return responseOf({ ret: 9, data: null }, 500);
  });
  return { ...fake, read: readerWith(fake.transport), entry: head, view, review: cutReview };
}

const responseOf = (payload, status = 200) => jsonResponse(payload, status);

// --- AC-1 ----------------------------------------------------------------

test("AC-1: readTarget requests only the pinned Post revisions URL and returns the saved head in review", async () => {
  const entry = revisionEntry({ editorial: { status: "In review" } });
  const fake = fakeTransport(() => okResponse(viewOf("Post", [entry])));
  assert.equal(API_ORIGIN, "http://127.0.0.1:8080");
  const result = await readerWith(fake.transport)(postTarget());
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].url, revisionsUrl("Post"));
  assert.equal(fake.calls[0].init.method, "GET");
  assert.equal(fake.calls[0].init.redirect, "manual");
  assert.equal(fake.calls[0].init.body, undefined);
  assert.equal(fake.calls[0].init.headers, undefined);
  assert.deepEqual(result, {
    kind: "Post",
    topicId: TOPIC,
    revisionId: REV,
    version: 2,
    text: "Saved head.",
    editorial: { status: "In review" },
    canDecide: true,
    blockedBy: null,
  });
});

test("AC-1: the exported default readTarget uses the plain function seam", () => {
  assert.equal(typeof readTarget, "function");
});

// --- AC-2 ----------------------------------------------------------------

test("AC-2: a Post with absent editorial maps to Draft", async () => {
  const { read } = postReader({ entry: revisionEntry() });
  const result = await read(postTarget());
  assert.deepEqual(result.editorial, { status: "Draft" });
  assert.equal(result.canDecide, false);
  assert.equal(result.blockedBy, null);
});

test("AC-2: Read-only Post outcomes retain their exact status and note", async () => {
  const approved = postReader({
    entry: revisionEntry({ editorial: { status: "Approved" } }),
  });
  const approvedResult = await approved.read(postTarget());
  assert.deepEqual(approvedResult.editorial, { status: "Approved" });
  assert.equal(approvedResult.canDecide, false);

  const changes = postReader({
    entry: revisionEntry({
      editorial: { status: "Changes requested", note: "Show the sample size." },
    }),
  });
  const changesResult = await changes.read(postTarget());
  assert.deepEqual(changesResult.editorial, {
    status: "Changes requested",
    note: "Show the sample size.",
  });
  assert.equal(changesResult.canDecide, false);
});

// --- AC-3 ----------------------------------------------------------------

test("AC-3: a flagged approved Post shows an evidence blocker", async () => {
  const { read } = postReader({
    entry: revisionEntry({
      needsReview: true,
      editorial: { status: "Approved" },
    }),
  });
  const result = await read(postTarget());
  assert.equal(result.blockedBy, "evidence");
  assert.equal(result.canDecide, false);
  assert.deepEqual(result.editorial, { status: "Approved" });
});

test("AC-3: evidence outranks an In review Post", async () => {
  const { read } = postReader({
    entry: revisionEntry({
      needsReview: true,
      editorial: { status: "In review" },
    }),
  });
  const result = await read(postTarget());
  assert.equal(result.blockedBy, "evidence");
  assert.equal(result.canDecide, false);
});

// --- AC-4 ----------------------------------------------------------------

test("AC-4: a matching archived Post in review remains actionable under V07", async () => {
  const entry = revisionEntry({
    editorial: { status: "In review" },
    extraEntry: { archived: true, privateNote: "keep out" },
    extraRevision: { archived: true },
  });
  const view = viewOf("Post", [entry], { archived: true, token: "keep out" });
  const fake = fakeTransport(() => okResponse(view));
  const result = await readerWith(fake.transport)(postTarget());
  assert.equal(result.canDecide, true);
  assert.equal(result.blockedBy, null);
  assert.deepEqual(result.editorial, { status: "In review" });
});

// --- AC-5 ----------------------------------------------------------------

test("AC-5: empty Post history returns 409 without returning rows", async () => {
  const fake = fakeTransport(() => okResponse(viewOf("Post", [])));
  const error = await expectReviewError(
    readerWith(fake.transport)(postTarget()),
    409,
  );
  assert.equal("data" in error, false);
  assert.equal(error.message.includes("history"), false);
});

test("AC-5: a valid different Post head returns 409 without replacement or older copy", async () => {
  const replacement = revisionEntry({
    revisionId: OTHER_REV,
    text: "Replacement copy SECRET",
  });
  const older = revisionEntry({
    revisionId: REV,
    text: "Older row SECRET",
  });
  const fake = fakeTransport(() =>
    okResponse(viewOf("Post", [replacement, older])),
  );
  const error = await expectReviewError(
    readerWith(fake.transport)(postTarget()),
    409,
  );
  assert.equal(fake.calls.length, 1);
  assert.equal(error.message.includes("SECRET"), false);
  assert.equal(JSON.stringify(error).includes("SECRET"), false);
});

test("AC-5: a valid different Video head returns 409 before the review request", async () => {
  const replacement = revisionEntry({
    kind: "Video",
    revisionId: OTHER_REV,
    text: "Replacement script SECRET",
    editorial: { status: "Approved" },
  });
  const fake = fakeTransport(() => okResponse(viewOf("Video", [replacement])));
  const error = await expectReviewError(
    readerWith(fake.transport)(cutTarget()),
    409,
  );
  assert.equal(fake.calls.length, 1);
  assert.equal(error.message.includes("SECRET"), false);
});

// --- AC-6 ----------------------------------------------------------------

test("AC-6: a Video read requests matching history and exact job review", async () => {
  const entry = revisionEntry({
    kind: "Video",
    version: 3,
    text: "Saved script",
    editorial: { status: "Approved" },
  });
  const view = viewOf("Video", [entry]);
  const review = reviewOf();
  const fake = fakeTransport(({ url }) => {
    if (url === revisionsUrl("Video")) return okResponse(view);
    if (url === reviewUrl(REV, JOB)) return okResponse(review);
    return responseOf({ ret: 9, data: null }, 500);
  });
  const result = await readerWith(fake.transport)(cutTarget());
  assert.deepEqual(
    fake.calls.map((call) => call.url),
    [revisionsUrl("Video"), reviewUrl(REV, JOB)],
  );
  for (const call of fake.calls) {
    assert.equal(call.init.method, "GET");
    assert.equal(call.init.redirect, "manual");
  }
  assert.deepEqual(result, {
    kind: "Video",
    topicId: TOPIC,
    revisionId: REV,
    version: 3,
    jobId: JOB,
    scriptStatus: "Approved",
    decision: null,
    canDecide: true,
    blockedBy: null,
  });
});

// --- AC-7 ----------------------------------------------------------------

test("AC-7: missing Video editorial projects scriptStatus Draft", async () => {
  const { read } = cutReader({
    entry: { editorial: undefined },
    review: { blockedBy: "script", canDecide: false, canExport: false },
  });
  const result = await read(cutTarget());
  assert.equal(result.scriptStatus, "Draft");
  assert.equal(result.blockedBy, "script");
  assert.equal(result.canDecide, false);
});

test("AC-7: every V18 blocker disables actions and keeps a recorded decision", async () => {
  const cases = [
    { blockedBy: "archived", entry: { editorial: { status: "Approved" } } },
    { blockedBy: "superseded", entry: { editorial: { status: "Approved" } } },
    {
      blockedBy: "evidence",
      entry: { editorial: { status: "Approved" }, needsReview: true },
    },
    { blockedBy: "script", entry: { editorial: { status: "In review" } } },
    { blockedBy: "inputs", entry: { editorial: { status: "Approved" } } },
    { blockedBy: "artifacts", entry: { editorial: { status: "Approved" } } },
  ];
  for (const scenario of cases) {
    const { read } = cutReader({
      entry: scenario.entry,
      review: {
        decision: { status: "Approved" },
        blockedBy: scenario.blockedBy,
        canDecide: false,
        canExport: false,
      },
    });
    const result = await read(cutTarget());
    assert.equal(result.blockedBy, scenario.blockedBy, scenario.blockedBy);
    assert.equal(result.canDecide, false, scenario.blockedBy);
    assert.deepEqual(
      result.decision,
      { status: "Approved" },
      scenario.blockedBy,
    );
  }
});

test("AC-7: other script outcomes keep the upstream script status string", async () => {
  const inReview = cutReader({
    entry: { editorial: { status: "In review" } },
    review: { blockedBy: "script", canDecide: false, canExport: false },
  });
  assert.equal((await inReview.read(cutTarget())).scriptStatus, "In review");

  const changes = cutReader({
    entry: {
      editorial: { status: "Changes requested", note: "Tighten the ending" },
    },
    review: { blockedBy: "script", canDecide: false, canExport: false },
  });
  assert.equal((await changes.read(cutTarget())).scriptStatus, "Changes requested");
});

// --- AC-8 ----------------------------------------------------------------

test("AC-8: an unblocked approved cut keeps its status and is read-only", async () => {
  const { read } = cutReader({
    review: {
      decision: { status: "Approved" },
      canDecide: false,
      canExport: true,
      blockedBy: null,
    },
  });
  const result = await read(cutTarget());
  assert.deepEqual(result.decision, { status: "Approved" });
  assert.deepEqual(Object.keys(result.decision), ["status"]);
  assert.equal(result.canDecide, false);
  assert.equal(result.blockedBy, null);
});

test("AC-8: an unblocked feedback cut keeps note and positionMs", async () => {
  const { read } = cutReader({
    review: {
      decision: {
        status: "Changes requested",
        note: "Hold the result longer",
        positionMs: 12340,
      },
      canDecide: false,
      canExport: false,
      blockedBy: null,
    },
  });
  const result = await read(cutTarget());
  assert.deepEqual(result.decision, {
    status: "Changes requested",
    note: "Hold the result longer",
    positionMs: 12340,
  });
  assert.deepEqual(Object.keys(result.decision).sort(), [
    "note",
    "positionMs",
    "status",
  ]);
  assert.equal(result.canDecide, false);
  assert.equal(result.blockedBy, null);
  assert.equal("canExport" in result, false);
});

// --- AC-9 ----------------------------------------------------------------

test("AC-9: a Post projection exposes only documented phone fields", async () => {
  const privateEntry = revisionEntry({
    editorial: { status: "In review", private: "SECRET" },
    extraEntry: { private: "SECRET", brief: { internals: "SECRET" } },
    extraRevision: { lease: "SECRET" },
  });
  const older = revisionEntry({
    revisionId: OTHER_REV,
    text: "Unrelated older copy SECRET",
  });
  const view = viewOf("Post", [privateEntry, older], {
    choices: [{ snapshotId: SNAP, briefVersion: 1, token: "SECRET" }],
    private: "SECRET",
  });
  const fake = fakeTransport(() => okResponse(view));
  const result = await readerWith(fake.transport)(postTarget());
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
  assert.deepEqual(Object.keys(result.editorial), ["status"]);
  assert.equal(JSON.stringify(result).includes("SECRET"), false);
});

test("AC-9: a Video projection exposes only documented phone fields", async () => {
  const head = revisionEntry({
    kind: "Video",
    editorial: { status: "Approved", private: "SECRET" },
    extraEntry: { private: "SECRET" },
    extraRevision: { lease: "SECRET" },
  });
  const older = revisionEntry({
    kind: "Video",
    revisionId: OTHER_REV,
    text: "Unrelated script copy SECRET",
  });
  const view = viewOf("Video", [head, older], {
    choices: [{ snapshotId: SNAP, briefVersion: 1, token: "SECRET" }],
    private: "SECRET",
  });
  const review = reviewOf({ extra: "SECRET", artifacts: ["SECRET"] });
  const fake = fakeTransport(({ url }) =>
    url === revisionsUrl("Video") ? okResponse(view) : okResponse(review),
  );
  const result = await readerWith(fake.transport)(cutTarget());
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
  assert.equal(JSON.stringify(result).includes("SECRET"), false);
  assert.equal("text" in result, false);
});

// --- AC-10 ---------------------------------------------------------------

test("AC-10: malformed IDs, mismatched identities and malformed fields fail closed with 503", async (t) => {
  const badTargets = [
    ["target topicId", { kind: "Post", topicId: "nope", revisionId: REV }],
    ["target revisionId", { kind: "Post", topicId: TOPIC, revisionId: "nope" }],
    ["Video missing jobId", { kind: "Video", topicId: TOPIC, revisionId: REV }],
    [
      "Video malformed jobId",
      { kind: "Video", topicId: TOPIC, revisionId: REV, jobId: "nope" },
    ],
    ["unknown kind", { kind: "Both", topicId: TOPIC, revisionId: REV }],
    ["null target", null],
  ];
  for (const [label, target] of badTargets) {
    await t.test(label, async () => {
      const fake = fakeTransport(() => okResponse(viewOf("Post", [])));
      await expectReviewError(readerWith(fake.transport)(target), 503);
      assert.equal(fake.calls.length, 0);
    });
  }

  const badPostViews = [
    ["view malformed topic", viewOf("Post", [revisionEntry()], { topicId: "nope" })],
    [
      "view other topic",
      viewOf("Post", [revisionEntry()], { topicId: OTHER_TOPIC }),
    ],
    ["view other kind", viewOf("Video", [revisionEntry()], {})],
    ["history not an array", viewOf("Post", null)],
    ["head not an object", viewOf("Post", [null])],
    ["head revision missing", viewOf("Post", [{ needsReview: false }])],
    [
      "head revision malformed id",
      viewOf("Post", [revisionEntry({ revisionId: "nope" })]),
    ],
    [
      "different head with other topic",
      viewOf("Post", [revisionEntry({ revisionId: OTHER_REV, topicId: OTHER_TOPIC })]),
    ],
    [
      "different head with malformed topic",
      viewOf("Post", [revisionEntry({ revisionId: OTHER_REV, topicId: "nope" })]),
    ],
    [
      "different head with other kind",
      viewOf("Post", [revisionEntry({ revisionId: OTHER_REV, kind: "Video" })]),
    ],
    [
      "head revision other topic",
      viewOf("Post", [revisionEntry({ topicId: OTHER_TOPIC })]),
    ],
    [
      "head revision other kind",
      viewOf("Post", [revisionEntry({ kind: "Video" })]),
    ],
    [
      "head revision malformed snapshot",
      viewOf("Post", [revisionEntry({ snapshotId: "nope" })]),
    ],
    ...[0, -1, 2.5, "2", null].map((version) => [
      `invalid version ${String(version)}`,
      viewOf("Post", [revisionEntry({ version })]),
    ]),
    ...[42, "", "   ", "a\0b", "bad \uD800 surrogate", "a".repeat(4001)].map(
      (text, index) => [
        `malformed text case ${index}`,
        viewOf("Post", [revisionEntry({ text })]),
      ],
    ),
  ];
  for (const [label, view] of badPostViews) {
    await t.test(label, async () => {
      const fake = fakeTransport(() => okResponse(view));
      await expectReviewError(readerWith(fake.transport)(postTarget()), 503);
    });
  }

  const badReviews = [
    ["review missing", null],
    ["review other topic", reviewOf({ topicId: OTHER_TOPIC })],
    ["review malformed topic", reviewOf({ topicId: "nope" })],
    ["review other revision", reviewOf({ revisionId: OTHER_REV })],
    ["review malformed revision", reviewOf({ revisionId: "bad" })],
    ["review other job", reviewOf({ jobId: OTHER_JOB })],
    ["review malformed job", reviewOf({ jobId: "bad" })],
  ];
  for (const [label, review] of badReviews) {
    await t.test(label, async () => {
      const head = revisionEntry({
        kind: "Video",
        editorial: { status: "Approved" },
      });
      const view = viewOf("Video", [head]);
      const fake = fakeTransport(({ url }) =>
        url === revisionsUrl("Video")
          ? okResponse(view)
          : review === null
            ? okResponse(null)
            : okResponse(review),
      );
      await expectReviewError(readerWith(fake.transport)(cutTarget()), 503);
    });
  }

  await t.test("Video different head with mismatched topic", async () => {
    const head = revisionEntry({
      kind: "Video",
      revisionId: OTHER_REV,
      topicId: OTHER_TOPIC,
      editorial: { status: "Approved" },
    });
    const view = viewOf("Video", [head]);
    const fake = fakeTransport(() => okResponse(view));
    await expectReviewError(readerWith(fake.transport)(cutTarget()), 503);
    assert.equal(fake.calls.length, 1);
  });
});

// --- AC-11 ---------------------------------------------------------------

test("AC-11: a nonzero or missing ret returns 503", async () => {
  for (const payload of [
    envelope(viewOf("Post", [revisionEntry()]), 1),
    envelope(viewOf("Post", [revisionEntry()]), -1),
    { data: viewOf("Post", [revisionEntry()]) },
    { ret: "0", data: viewOf("Post", [revisionEntry()]) },
  ]) {
    const fake = fakeTransport(() => jsonResponse(payload));
    await expectReviewError(readerWith(fake.transport)(postTarget()), 503);
  }
});

test("AC-11: an unknown blocker returns 503", async () => {
  const { read } = cutReader({
    review: { blockedBy: "bogus", canDecide: false, canExport: false },
  });
  await expectReviewError(read(cutTarget()), 503);
});

test("AC-11: malformed Post editorial outcomes return 503", async () => {
  const cases = [
    { status: "Draft" },
    { status: "Rejected" },
    { status: "Approved", note: "stale" },
    { status: "Approved", note: null },
    { status: "In review", note: "stale" },
    { status: "Changes requested" },
    { status: "Changes requested", note: "   " },
    { status: "Changes requested", note: "bad\0note" },
    { status: "Changes requested", note: "a".repeat(501) },
    { status: "Changes requested", note: 7 },
  ];
  for (const editorial of cases) {
    const { read } = postReader({
      entry: revisionEntry({ editorial }),
    });
    await expectReviewError(read(postTarget()), 503);
  }
});

test("AC-11: malformed cut decisions return 503", async () => {
  const malformed = [
    { status: "Rejected" },
    { status: "In review" },
    { status: "Approved", note: "stale" },
    { status: "Approved", positionMs: 0 },
    { status: "Changes requested" },
    { status: "Changes requested", note: "Hold" },
    { status: "Changes requested", positionMs: 10 },
    { status: "Changes requested", note: "   ", positionMs: 10 },
    { status: "Changes requested", note: "bad\0note", positionMs: 10 },
    {
      status: "Changes requested",
      note: "a".repeat(501),
      positionMs: 10,
    },
    { status: "Changes requested", note: 7, positionMs: 10 },
    { status: "Changes requested", note: "Hold", positionMs: -1 },
    { status: "Changes requested", note: "Hold", positionMs: 1.5 },
    { status: "Changes requested", note: "Hold", positionMs: "10" },
    { status: "Changes requested", note: "Hold", positionMs: MAX_POSITION_MS + 1 },
  ];
  for (const decision of malformed) {
    const { read } = cutReader({
      review: { decision, canDecide: false, canExport: false },
    });
    await expectReviewError(read(cutTarget()), 503);
  }
  const missing = cutReader({
    review: { decision: undefined, canDecide: false, canExport: false },
  });
  await expectReviewError(missing.read(cutTarget()), 503);
});

test("AC-11: contradictory eligibility flags return 503", async () => {
  const approvals = { status: "Approved" };
  const feedback = {
    status: "Changes requested",
    note: "Hold",
    positionMs: 1,
  };
  const cases = [
    ["decidable while blocked", { blockedBy: "archived", canDecide: true, canExport: false }],
    [
      "decidable while decided",
      { decision: approvals, blockedBy: null, canDecide: true, canExport: true },
    ],
    [
      "undecidable while unblocked and undecided",
      { blockedBy: null, canDecide: false, canExport: false },
    ],
    [
      "exportable while undecided",
      { blockedBy: null, canDecide: true, canExport: true },
    ],
    [
      "exportable while blocked",
      { decision: approvals, blockedBy: "archived", canDecide: false, canExport: true },
    ],
    [
      "exportable on feedback",
      { decision: feedback, blockedBy: null, canDecide: false, canExport: true },
    ],
    [
      "not exportable when approved",
      { decision: approvals, blockedBy: null, canDecide: false, canExport: false },
    ],
    [
      "non-boolean canDecide",
      { blockedBy: null, canDecide: "true", canExport: false },
    ],
    [
      "non-boolean canExport",
      { decision: approvals, blockedBy: null, canDecide: false, canExport: 1 },
    ],
    [
      "missing canDecide",
      { blockedBy: null, canDecide: undefined, canExport: false },
    ],
    [
      "missing blockedBy",
      { blockedBy: undefined, canDecide: true, canExport: false },
    ],
  ];
  for (const [label, review] of cases) {
    const { read } = cutReader({ review });
    await expectReviewError(read(cutTarget()), 503);
  }
});

// --- AC-12 ---------------------------------------------------------------

test("AC-12: an unblocked cut alongside a flagged head returns 503", async () => {
  const { read } = cutReader({
    entry: { needsReview: true },
    review: { blockedBy: null, canDecide: true, canExport: false },
  });
  await expectReviewError(read(cutTarget()), 503);
});

test("AC-12: an unblocked cut alongside an unapproved script returns 503", async () => {
  for (const editorial of [
    undefined,
    { status: "In review" },
    { status: "Changes requested", note: "Tighten it" },
  ]) {
    const { read } = cutReader({
      entry: { editorial },
      review: { blockedBy: null, canDecide: true, canExport: false },
    });
    await expectReviewError(read(cutTarget()), 503);
  }
});

test("AC-12: earlier archived or superseded blockers are retained when evidence is flagged", async () => {
  for (const blockedBy of ["archived", "superseded", "evidence"]) {
    const { read } = cutReader({
      entry: { needsReview: true },
      review: { blockedBy, canDecide: false, canExport: false },
    });
    const result = await read(cutTarget());
    assert.equal(result.blockedBy, blockedBy);
    assert.equal(result.canDecide, false);
  }
});

test("AC-12: evidence outranks an unapproved script blocker", async () => {
  const { read } = cutReader({
    entry: { needsReview: true, editorial: undefined },
    review: { blockedBy: "evidence", canDecide: false, canExport: false },
  });
  const result = await read(cutTarget());
  assert.equal(result.blockedBy, "evidence");
  assert.equal(result.scriptStatus, "Draft");
});

// --- AC-13 ---------------------------------------------------------------

test("AC-13: upstream 404 and 409 retain their status without leaking the body", async () => {
  for (const status of [400, 404, 409]) {
    const fake = fakeTransport(() =>
      responseOf({ ret: -status, data: "TOP SECRET UPSTREAM BODY" }, status),
    );
    const error = await expectReviewError(
      readerWith(fake.transport)(postTarget()),
      status,
    );
    assert.equal(fake.calls.length, 1);
    assert.equal(error.message.includes("SECRET"), false);
    assert.equal(JSON.stringify(error).includes("SECRET"), false);
  }
});

test("AC-13: a Video review 409 retains its status without leaking the body", async () => {
  const head = revisionEntry({
    kind: "Video",
    editorial: { status: "Approved" },
  });
  const view = viewOf("Video", [head]);
  const fake = fakeTransport(({ url }) =>
    url === revisionsUrl("Video")
      ? okResponse(view)
      : responseOf({ ret: -409, data: "TOP SECRET REVIEW" }, 409),
  );
  const error = await expectReviewError(
    readerWith(fake.transport)(cutTarget()),
    409,
  );
  assert.equal(fake.calls.length, 2);
  assert.equal(error.message.includes("SECRET"), false);
});

// --- AC-14 ---------------------------------------------------------------

test("AC-14: a redirect yields sanitized 503 without following it", async () => {
  const fake = fakeTransport(
    () =>
      new Response("TOP SECRET REDIRECT BODY", {
        status: 302,
        headers: { location: "http://127.0.0.1:9999/elsewhere" },
      }),
  );
  const error = await expectReviewError(
    readerWith(fake.transport)(postTarget()),
    503,
  );
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].init.redirect, "manual");
  assert.equal(fake.calls[0].url, revisionsUrl("Post"));
  assert.equal(error.message.includes("SECRET"), false);
});

test("AC-14: invalid JSON yields sanitized 503 without retrying", async () => {
  const fake = fakeTransport(() => textResponse("{not json SECRET", 200));
  const error = await expectReviewError(
    readerWith(fake.transport)(postTarget()),
    503,
  );
  assert.equal(fake.calls.length, 1);
  assert.equal(error.message.includes("SECRET"), false);
});

test("AC-14: a network failure yields sanitized 503 without retrying", async () => {
  const fake = fakeTransport(() => {
    throw new Error("connect ECONNREFUSED SECRET");
  });
  const error = await expectReviewError(
    readerWith(fake.transport)(postTarget()),
    503,
  );
  assert.equal(fake.calls.length, 1);
  assert.equal(error.message.includes("SECRET"), false);
  assert.equal(error.message.includes("ECONNREFUSED"), false);
});

test("AC-14: a ten-second timeout aborts the request and yields 503", { timeout: 1000 }, async () => {
  assert.equal(READ_TIMEOUT_MS, 10000);
  let observedSignal;
  let aborted = false;
  const fake = fakeTransport(({ init }) => {
    observedSignal = init.signal;
    return new Promise(() => {
      init.signal.addEventListener("abort", () => {
        aborted = true;
      });
    });
  });
  const started = Date.now();
  const error = await expectReviewError(
    readerWith(fake.transport, { timeoutMs: 25 })(postTarget()),
    503,
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 15, `timeout waited ${elapsed}ms`);
  assert.equal(fake.calls.length, 1);
  assert.ok(observedSignal instanceof AbortSignal);
  assert.equal(aborted, true);
  assert.equal(error.message.includes("timeout"), false);
});

test("AC-14: a timeout applies to each call of a Video read", { timeout: 1000 }, async () => {
  const head = revisionEntry({
    kind: "Video",
    editorial: { status: "Approved" },
  });
  let calls = 0;
  const transport = (url, init) => {
    calls += 1;
    if (calls === 1) return Promise.resolve(okResponse(viewOf("Video", [head])));
    return new Promise((resolve) => {
      init.signal.addEventListener("abort", () => resolve());
    });
  };
  await expectReviewError(
    readerWith(transport, { timeoutMs: 25 })(cutTarget()),
    503,
  );
  assert.equal(calls, 2);
});
