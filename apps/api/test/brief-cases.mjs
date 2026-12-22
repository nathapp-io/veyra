/**
 * Shared brief-read scenarios.
 *
 * Both the memory store and the PostgreSQL store must answer these the same
 * way, so the memory suite and the database suite run the exact same cases
 * against whichever TOPIC_STORE they opened. Every fixture is created through
 * the public store API, so no case depends on one storage's internals.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

/** A brief preview token is a lowercase SHA-256 digest. */
const TOKEN = /^[0-9a-f]{64}$/;

/** The public fields of one piece of evidence; nothing private may appear. */
const EVIDENCE_FIELDS = ["claimId", "kind", "sourceId", "text", "value"];

const topic = (title = "Sample") => ({
  id: randomUUID(),
  title,
  format: "Post",
});
const source = (kind, value) => ({ id: randomUUID(), kind, value });
const claim = (sourceId, text) => ({
  id: randomUUID(),
  sourceId,
  text,
  status: "open",
});

/**
 * Populates one topic with two sources and four claims covering every status,
 * including two verified claims that cite the same source. The verified claims
 * are verified in reverse insertion order, so evidence ordered by status-change
 * time would come back in the wrong order.
 */
async function mixedFixture(store) {
  const subject = topic("Mixed");
  await store.insert(subject);
  const notes = source("citation", "Lab notes");
  const page = source("url", "https://example.org/data");
  await store.addSource(subject.id, notes);
  await store.addSource(subject.id, page);

  const size = claim(notes.id, "Sample size");
  const aside = claim(page.id, "Unrelated remark");
  const duration = claim(notes.id, "Duration");
  const contested = claim(page.id, "Contested remark");
  for (const row of [size, aside, duration, contested]) {
    await store.addClaim(subject.id, row);
  }
  await store.setClaimStatus(subject.id, duration.id, "verified");
  await store.setClaimStatus(subject.id, size.id, "verified");
  await store.setClaimStatus(subject.id, contested.id, "disputed");

  const notesCitation = { kind: "citation", value: "Lab notes" };
  return {
    subject,
    notes,
    page,
    size,
    aside,
    duration,
    contested,
    expectedVerified: [
      {
        claimId: size.id,
        text: "Sample size",
        sourceId: notes.id,
        ...notesCitation,
      },
      {
        claimId: duration.id,
        text: "Duration",
        sourceId: notes.id,
        ...notesCitation,
      },
    ],
  };
}

async function missingTopic(store) {
  assert.equal(await store.readBrief(randomUUID()), null);
}

async function emptyTopic(store) {
  const subject = topic("Empty");
  await store.insert(subject);
  const view = await store.readBrief(subject.id);
  assert.deepEqual(view, {
    previewToken: view.previewToken,
    verified: [],
    openCount: 0,
    disputedCount: 0,
    history: [],
  });
  assert.match(view.previewToken, TOKEN);
}

async function verifiedEvidence(store) {
  const { subject, expectedVerified } = await mixedFixture(store);
  const view = await store.readBrief(subject.id);
  assert.deepEqual(view.verified, expectedVerified);
  for (const evidence of view.verified) {
    assert.deepEqual(Object.keys(evidence).sort(), EVIDENCE_FIELDS);
  }
}

async function independentCounts(store) {
  const { subject } = await mixedFixture(store);
  const view = await store.readBrief(subject.id);
  assert.equal(view.openCount, 1);
  assert.equal(view.disputedCount, 1);
}

async function stableToken(store) {
  const { subject } = await mixedFixture(store);
  const first = await store.readBrief(subject.id);
  const second = await store.readBrief(subject.id);
  assert.match(first.previewToken, TOKEN);
  assert.equal(second.previewToken, first.previewToken);
}

async function openToVerified(store) {
  const { subject, aside } = await mixedFixture(store);
  const before = await store.readBrief(subject.id);
  await store.setClaimStatus(subject.id, aside.id, "verified");
  const after = await store.readBrief(subject.id);
  assert.notEqual(after.previewToken, before.previewToken);
}

async function openToDisputed(store) {
  const { subject, aside } = await mixedFixture(store);
  const before = await store.readBrief(subject.id);
  await store.setClaimStatus(subject.id, aside.id, "disputed");
  const after = await store.readBrief(subject.id);
  assert.equal(after.openCount, 0);
  assert.equal(after.disputedCount, 2);
  assert.equal(after.previewToken, before.previewToken);
}

async function verificationCycle(store) {
  const { subject, size } = await mixedFixture(store);
  const before = await store.readBrief(subject.id);
  await store.setClaimStatus(subject.id, size.id, "open");
  await store.setClaimStatus(subject.id, size.id, "verified");
  const after = await store.readBrief(subject.id);
  // The visible preview is identical again; only the private counter moved.
  assert.deepEqual(after.verified, before.verified);
  assert.notEqual(after.previewToken, before.previewToken);
}

async function repeatedVerifiedWrite(store) {
  const { subject, size } = await mixedFixture(store);
  const before = await store.readBrief(subject.id);
  for (let write = 0; write < 3; write += 1) {
    await store.setClaimStatus(subject.id, size.id, "verified");
  }
  const after = await store.readBrief(subject.id);
  assert.equal(after.previewToken, before.previewToken);
}

/** Acceptance criterion, case name and the scenario that proves it. */
export const sharedBriefCases = [
  ["AC-5", "readBrief returns null for a missing topic", missingTopic],
  [
    "AC-6",
    "an empty topic returns empty arrays, zero counts and a lowercase 64-hex token",
    emptyTopic,
  ],
  [
    "AC-7",
    "a mixed fixture returns only verified evidence in insertion order with exact citations",
    verifiedEvidence,
  ],
  [
    "AC-8",
    "a mixed fixture reports independent open and disputed counts",
    independentCounts,
  ],
  [
    "AC-9",
    "repeated reads of unchanged evidence keep the same token",
    stableToken,
  ],
  [
    "AC-10",
    "an open claim moving to verified changes the token",
    openToVerified,
  ],
  [
    "AC-11",
    "changing only an open claim to disputed leaves the token unchanged",
    openToDisputed,
  ],
  [
    "AC-12",
    "a verified to open to verified cycle changes the token",
    verificationCycle,
  ],
  [
    "AC-13",
    "a repeated verified status write keeps the token unchanged",
    repeatedVerifiedWrite,
  ],
];
