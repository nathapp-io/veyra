/**
 * Shared HTTP scenarios for POST /topics/:id/outputs/:kind/decisions.
 *
 * The memory suite and the database suite run these exact cases through
 * Fastify injection against whichever TOPIC_STORE the application opened, so
 * the route, its validation and its error envelopes are exercised in both
 * storage modes. Fixtures are seeded through the public store API; the store's
 * recordDecision is wrapped by a forwarding spy that records every call before
 * delegating to the real implementation.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";
import { cleanBrief } from "./save-revision-cases.mjs";

const IN_REVIEW = "In review";
const APPROVED = "Approved";
const CHANGES = "Changes requested";

/** A clone through JSON so a later mutation cannot alias stored state. */
const snap = (value) => JSON.parse(JSON.stringify(value));

/** Saves a revision on top of the current head of one kind. */
async function saveHead(store, topicId, kind, snapshotId, text) {
  const before = await store.readRevisions(topicId, kind);
  const view = await store.saveRevision(topicId, kind, {
    snapshotId,
    expectedHeadId: before.history[0]?.revision.id ?? null,
    text,
  });
  assert.ok(view.history, `saving the ${kind} head must succeed`);
  return view;
}

/**
 * Opens one application against the selected storage mode, seeds a clean topic
 * with a saved Post and Video head, and runs one scenario with a forwarding
 * recordDecision spy. The application is closed after the test.
 */
export async function withDecisionsHttpApp(databaseUrl, t, scenario) {
  const old = process.env.VEYRA_DATABASE_URL;
  if (databaseUrl) process.env.VEYRA_DATABASE_URL = databaseUrl;
  else delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  t.after(async () => {
    await app.close();
    if (old === undefined) delete process.env.VEYRA_DATABASE_URL;
    else process.env.VEYRA_DATABASE_URL = old;
  });
  await app.init();
  const store = app.get(TOPIC_STORE);
  const server = app.getHttpAdapter().getInstance();
  const inject = (method, url, payload) => server.inject({
    method, url, ...(payload === undefined ? {} : { payload }),
  });
  /** Sends an exact JSON text, so non-object bodies reach the handler. */
  const sendJson = (method, url, text) => server.inject({
    method, url, payload: text, headers: { "content-type": "application/json" },
  });

  const calls = [];
  const forwarding = store.recordDecision.bind(store);
  store.recordDecision = (...args) => {
    calls.push(args);
    return forwarding(...args);
  };

  /** A fresh clean topic carrying one saved Post head and one Video head. */
  const seedTopic = async (title = "Decisions") => {
    const { subject, brief } = await cleanBrief(store, "Both", title);
    const post = await saveHead(store, subject.id, "Post", brief.id, "Post draft");
    const video = await saveHead(store, subject.id, "Video", brief.id, "Video draft");
    return {
      topicId: subject.id,
      snapshotId: brief.id,
      postHead: post.history[0].revision.id,
      videoHead: video.history[0].revision.id,
    };
  };

  const seeded = await seedTopic();
  const decide = (topicId, kind, body) => inject(
    "POST",
    `/topics/${topicId}/outputs/${kind}/decisions`,
    body,
  );

  await scenario({ app, store, inject, sendJson, decide, calls, seedTopic, ...seeded });
}

async function ac1({ decide, calls, topicId, postHead }) {
  const response = await decide(topicId.toUpperCase(), "Post", {
    revisionId: postHead.toUpperCase(),
    status: IN_REVIEW,
  });
  assert.equal(response.statusCode, 201, response.body);
  assert.deepEqual(calls, [
    [topicId, "Post", { revisionId: postHead, status: IN_REVIEW }],
  ]);
}

async function ac2({ decide, calls, topicId, videoHead }) {
  const submitted = await decide(topicId, "Video", { revisionId: videoHead, status: IN_REVIEW });
  assert.equal(submitted.statusCode, 201, submitted.body);
  const approved = await decide(topicId, "Video", { revisionId: videoHead, status: APPROVED });
  assert.equal(approved.statusCode, 201, approved.body);
  assert.deepEqual(calls, [
    [topicId, "Video", { revisionId: videoHead, status: IN_REVIEW }],
    [topicId, "Video", { revisionId: videoHead, status: APPROVED }],
  ]);
  assert.deepEqual(approved.json().data.history[0].editorial, { status: APPROVED });
}

async function ac3({ decide, calls, topicId, postHead }) {
  const submitted = await decide(topicId, "Post", { revisionId: postHead, status: IN_REVIEW });
  assert.equal(submitted.statusCode, 201, submitted.body);
  calls.splice(0);
  const changed = await decide(topicId, "Post", {
    revisionId: postHead,
    status: CHANGES,
    note: " Show units ",
  });
  assert.equal(changed.statusCode, 201, changed.body);
  assert.deepEqual(calls, [
    [topicId, "Post", { revisionId: postHead, status: CHANGES, note: "Show units" }],
  ]);
}

async function ac4({ store, decide, calls, seedTopic }) {
  for (const [status, note] of [[IN_REVIEW], [APPROVED], [CHANGES, "Explain the sample size."]]) {
    const seeded = await seedTopic(`Envelope ${status}`);
    if (status !== IN_REVIEW) {
      const submitted = await decide(seeded.topicId, "Post", {
        revisionId: seeded.postHead,
        status: IN_REVIEW,
      });
      assert.equal(submitted.statusCode, 201, submitted.body);
    }
    const before = snap(await store.readRevisions(seeded.topicId, "Post"));
    const body = note === undefined
      ? { revisionId: seeded.postHead, status }
      : { revisionId: seeded.postHead, status, note };
    const seen = calls.length;
    const response = await decide(seeded.topicId, "Post", body);
    assert.equal(response.statusCode, 201, `${status}: ${response.body}`);
    assert.equal(calls.length, seen + 1, status);
    const expected = before;
    expected.history[0].editorial = note === undefined ? { status } : { status, note };
    assert.deepEqual(response.json(), { ret: 0, data: expected }, status);
    assert.equal(response.json().ret, 0, status);
    // The editorial projection never carries the request's revisionId.
    assert.deepEqual(
      Object.keys(response.json().data.history[0].editorial).sort(),
      note === undefined ? ["status"] : ["note", "status"],
      status,
    );
  }
}

async function ac5({ inject, decide, topicId, postHead, videoHead }) {
  /** The revisions GET must answer with exactly the successful POST envelope. */
  const same = async (kind, posted, label) => {
    assert.equal(posted.statusCode, 201, `${label}: ${posted.body}`);
    const read = await inject("GET", `/topics/${topicId.toUpperCase()}/outputs/${kind}/revisions`);
    assert.equal(read.statusCode, 200, `${label}: ${read.body}`);
    assert.deepEqual(read.json(), posted.json(), label);
    return read.json().data;
  };

  const submitted = await decide(topicId, "Post", { revisionId: postHead, status: IN_REVIEW });
  const inReview = await same("Post", submitted, "In review");
  assert.deepEqual(inReview.history[0].editorial, { status: IN_REVIEW });

  const changed = await decide(topicId, "Post", {
    revisionId: postHead,
    status: CHANGES,
    note: " Explain the sample size. ",
  });
  const requested = await same("Post", changed, "Changes requested");
  assert.deepEqual(requested.history[0].editorial, {
    status: CHANGES,
    note: "Explain the sample size.",
  });

  const videoSubmitted = await decide(topicId, "Video", {
    revisionId: videoHead,
    status: IN_REVIEW,
  });
  assert.equal(videoSubmitted.statusCode, 201, videoSubmitted.body);
  const approved = await decide(topicId, "Video", { revisionId: videoHead, status: APPROVED });
  const video = await same("Video", approved, "Approved");
  assert.deepEqual(video.history[0].editorial, { status: APPROVED });
  // The decided Post view is unchanged by the Video decision.
  const post = await inject("GET", `/topics/${topicId}/outputs/Post/revisions`);
  assert.deepEqual(post.json().data, requested);
}

async function ac6({ decide, calls, topicId, postHead }) {
  const base = { revisionId: postHead, status: IN_REVIEW };
  const invalid = [
    ["not-a-uuid", "Post", base],
    [`${topicId.slice(0, 35)}`, "Post", base],
    [topicId, "post", base],
    [topicId, "POST", base],
    [topicId, "Both", base],
    [topicId, "Audio", base],
    [topicId, "Post ", base],
    [topicId, "Post", { ...base, revisionId: "not-a-uuid" }],
    [topicId, "Post", { ...base, revisionId: "" }],
    [topicId, "Post", { ...base, revisionId: `${postHead}0` }],
    [topicId, "Post", { ...base, revisionId: postHead.slice(0, 35) }],
    [topicId, "Post", { ...base, revisionId: 42 }],
    [topicId, "Post", { ...base, revisionId: null }],
  ];
  for (const [id, kind, body] of invalid) {
    const response = await decide(id, kind, body);
    assert.equal(response.statusCode, 400, `${id} ${kind} ${JSON.stringify(body)}`);
  }
  assert.deepEqual(calls, [], "an invalid request never reaches the store");
}

async function ac7({ decide, sendJson, calls, topicId, postHead }) {
  const url = `/topics/${topicId}/outputs/Post/decisions`;
  for (const text of ["[]", "null", '"Approved"', "42", "true", '""']) {
    const response = await sendJson("POST", url, text);
    assert.equal(response.statusCode, 400, `${text}: ${response.body}`);
  }
  const invalid = [
    {},
    { status: IN_REVIEW },
    { revisionId: postHead },
    { revisionId: postHead, status: IN_REVIEW, extra: true },
    { revisionId: postHead, status: IN_REVIEW, note: "" },
    { revisionId: postHead, status: IN_REVIEW, note: null },
    { revisionId: postHead, status: IN_REVIEW, note: "Explain the sample size." },
    { revisionId: postHead, status: APPROVED, note: "Explain the sample size." },
    { revisionId: postHead, status: APPROVED, note: "" },
    { revisionId: postHead, status: APPROVED, note: null },
    { revisionId: postHead, status: CHANGES, note: "Give it context", extra: true },
    { revisionId: postHead, status: "in review" },
    { revisionId: postHead, status: "APPROVED" },
    { revisionId: postHead, status: "In Review" },
    { revisionId: postHead, status: "Approved " },
    { revisionId: postHead, status: "Approve" },
    { revisionId: postHead, status: "Rejected" },
    { revisionId: postHead, status: 1 },
    { revisionId: postHead, status: null },
    { revisionId: postHead, status: true },
    { revisionId: postHead, status: ["Approved"] },
  ];
  for (const body of invalid) {
    const response = await decide(topicId, "Post", body);
    assert.equal(response.statusCode, 400, `${JSON.stringify(body)}: ${response.body}`);
  }
  assert.deepEqual(calls, [], "a malformed body never reaches the store");
}

async function ac8({ decide, calls, topicId, postHead }) {
  const submitted = await decide(topicId, "Post", { revisionId: postHead, status: IN_REVIEW });
  assert.equal(submitted.statusCode, 201, submitted.body);
  const seen = calls.length;
  const change = (note) => ({ revisionId: postHead, status: CHANGES, note });
  const invalid = [
    { revisionId: postHead, status: CHANGES },
    change(42),
    change(null),
    change(true),
    change(["Explain the sample size."]),
    change({ text: "Explain the sample size." }),
    change(""),
    change("   "),
    change("\n\t "),
    change("Use units\0"),
    change("\0"),
    change("\ud800"),
    change("Explain \udfff"),
    change("x".repeat(501)),
    change(`${"x".repeat(500)} `),
    change(` ${"x".repeat(500)}`),
    change(`${"😀".repeat(500)} `),
    change(`${"😀".repeat(500)}\n`),
  ];
  for (const body of invalid) {
    const response = await decide(topicId, "Post", body);
    assert.equal(response.statusCode, 400, `${JSON.stringify(body.note)}: ${response.body}`);
  }
  assert.equal(calls.length, seen, "an invalid note never reaches the store");
  // The same submitted head accepts a well-formed reason, so the rejections
  // above came from validation and not from the state machine.
  const accepted = await decide(topicId, "Post", change("Explain the sample size."));
  assert.equal(accepted.statusCode, 201, accepted.body);
}

async function ac9({ decide, inject, calls, seedTopic }) {
  const accepted = [
    ["a", "a"],
    ["😀", "😀"],
    ["é".repeat(500), "é".repeat(500)],
    [`${"a".repeat(499)}😀`, `${"a".repeat(499)}😀`],
    ["😀".repeat(500), "😀".repeat(500)],
    // 500 raw code points including padding; the stored note is the trimmed text.
    [` ${"a".repeat(498)} `, "a".repeat(498)],
  ];
  for (const [raw, stored] of accepted) {
    assert.ok(Array.from(raw).length <= 500, `${raw.length} raw code units fit 500 code points`);
    const seeded = await seedTopic(`Accepted note ${stored.length}`);
    const submitted = await decide(seeded.topicId, "Post", {
      revisionId: seeded.postHead,
      status: IN_REVIEW,
    });
    assert.equal(submitted.statusCode, 201, submitted.body);
    calls.splice(0);
    const response = await decide(seeded.topicId, "Post", {
      revisionId: seeded.postHead,
      status: CHANGES,
      note: raw,
    });
    const points = Array.from(raw).length;
    assert.equal(response.statusCode, 201, `${points} raw code points: ${response.body}`);
    assert.deepEqual(response.json().data.history[0].editorial, {
      status: CHANGES,
      note: stored,
    });
    assert.deepEqual(calls, [
      [seeded.topicId, "Post", { revisionId: seeded.postHead, status: CHANGES, note: stored }],
    ]);
    const read = await inject("GET", `/topics/${seeded.topicId}/outputs/Post/revisions`);
    assert.equal(read.statusCode, 200, read.body);
    assert.deepEqual(read.json().data.history[0].editorial, {
      status: CHANGES,
      note: stored,
    });
  }
}

async function ac10({ decide, calls, topicId, postHead }) {
  const valid = await decide(topicId, "Post", { revisionId: postHead, status: IN_REVIEW });
  assert.equal(valid.statusCode, 201, valid.body);
  assert.equal(calls.length, 1);
  const repeats = [
    { revisionId: postHead, status: IN_REVIEW, extra: true },
    { revisionId: postHead, status: APPROVED, extra: true },
    { revisionId: postHead, status: CHANGES, note: "Explain the sample size.", extra: true },
  ];
  for (const body of repeats) {
    const response = await decide(topicId, "Post", body);
    assert.equal(response.statusCode, 400, `${JSON.stringify(body)}: ${response.body}`);
  }
  assert.equal(calls.length, 1, "the invalid repeats never reach the store");
  const view = await decide(topicId, "Post", { revisionId: postHead, status: IN_REVIEW });
  assert.equal(view.statusCode, 409, view.body);
  assert.equal(calls.length, 2, "only the well-formed repeat reached storage");
}

async function ac11({ decide, calls, topicId, postHead }) {
  const missing = randomUUID();
  const body = { revisionId: postHead, status: IN_REVIEW };
  const response = await decide(missing, "Post", body);
  assert.equal(response.statusCode, 404, response.body);
  assert.equal(response.body.includes(postHead), false);
  assert.deepEqual(calls, [[missing, "Post", body]]);
  // The same body on an existing topic succeeds, so the 404 resolves the
  // missing topic instead of a missing route.
  const existing = await decide(topicId, "Post", body);
  assert.equal(existing.statusCode, 201, existing.body);
}

async function ac12({ store, decide, inject, topicId, postHead, snapshotId }) {
  // Approval is not a legal transition from a Draft head.
  const illegal = await decide(topicId, "Post", { revisionId: postHead, status: APPROVED });
  assert.equal(illegal.statusCode, 409, illegal.body);
  const untouched = await store.readRevisions(topicId, "Post");
  assert.equal("editorial" in untouched.history[0], false, "a failed transition appends nothing");

  const submitted = await decide(topicId, "Post", { revisionId: postHead, status: IN_REVIEW });
  assert.equal(submitted.statusCode, 201, submitted.body);

  // An intervening save moves the head past the revision under review.
  const saved = await inject("POST", `/topics/${topicId}/outputs/Post/revisions`, {
    snapshotId,
    expectedHeadId: postHead,
    text: "Newer draft",
  });
  assert.equal(saved.statusCode, 201, saved.body);
  assert.notEqual(saved.json().data.history[0].revision.id, postHead);

  const stale = await decide(topicId, "Post", { revisionId: postHead, status: APPROVED });
  assert.equal(stale.statusCode, 409, stale.body);
  const after = await store.readRevisions(topicId, "Post");
  assert.deepEqual(after, saved.json().data, "the stale approval changes nothing");
  assert.deepEqual(after.history[1].editorial, { status: IN_REVIEW });
}

async function ac13({ store, decide, calls, topicId, postHead }) {
  const original = store.recordDecision;
  store.recordDecision = async () => {
    calls.push(["rejected"]);
    throw new Error("synthetic-secret driver detail");
  };
  try {
    const response = await decide(topicId, "Post", { revisionId: postHead, status: IN_REVIEW });
    assert.equal(response.statusCode, 503, response.body);
    assert.deepEqual(response.json(), { ret: -503, message: "Topic database unavailable" });
    assert.equal(response.body.includes("synthetic-secret"), false);
    assert.equal(response.body.includes("driver detail"), false);
    assert.deepEqual(calls, [["rejected"]], "the failing store call is still reached once");
  } finally {
    store.recordDecision = original;
  }
}

async function libraryProgress({store,inject,decide,topicId,postHead,snapshotId}) {
  const read = async () => {
    const r=await inject("GET","/topics/progress");
    assert.equal(r.statusCode,200,r.body);
    return r.json().data;
  };
  await decide(topicId,"Post",{revisionId:postHead,status:IN_REVIEW});
  await decide(topicId,"Post",{revisionId:postHead,status:APPROVED});
  await saveHead(store,topicId,"Video",snapshotId,"Private text");
  const expected={id:topicId,hasSource:true,verified:true,brief:1,
    Post:{version:1,status:APPROVED,needsReview:false},
    Video:{version:2,status:"Draft",needsReview:false}};
  assert.deepEqual(await read(),[expected]);
  const {claims}=await store.research(topicId);
  await store.setClaimStatus(topicId,claims[0].id,"open");
  await store.setClaimStatus(topicId,claims[0].id,"verified");
  expected.brief=null;
  expected.Post.needsReview=expected.Video.needsReview=true;
  assert.deepEqual(await read(),[expected]);
  await store.patchTopic(topicId,{archived:true});
  assert.deepEqual(await read(),[]);
}

export const sharedDecisionHttpCases = [
  ["Library","progress keeps separate heads, hides content and preserves rechecks",libraryProgress],
  ["AC-1", "uppercase UUIDs are normalized and forwarded as In review", ac1],
  ["AC-2", "approving a submitted Video forwards Approved once", ac2],
  ["AC-3", "a padded change reason reaches the store trimmed", ac3],
  ["AC-4", "each transition answers with the full updated view in the Result envelope", ac4],
  ["AC-5", "the revisions GET repeats the successful decisions view", ac5],
  ["AC-6", "an invalid topic id, revision id or kind is a 400", ac6],
  ["AC-7", "a non-object or wrongly keyed body is a 400", ac7],
  ["AC-8", "an unusable change reason is a 400 before trimming", ac8],
  ["AC-9", "one to 500 code points including astral characters are accepted", ac9],
  ["AC-10", "an extra-key repeat after a valid submission adds no store call", ac10],
  ["AC-11", "a well-formed decision on an absent topic is a 404", ac11],
  ["AC-12", "a store conflict, including a stale approval, is a 409", ac12],
  ["AC-13", "a rejected storage promise answers the sanitized 503", ac13],
];
