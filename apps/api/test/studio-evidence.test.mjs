// SPEC-030 R1: what the current drafts of a run cite, against the topic's evidence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { citedQuotes, sourceKind } from "../dist/modules/topics/studio-evidence.js";

const url = "https://example.com/a", other = "https://example.com/b";
let n = 0;
const cite = (quote, extra = {}) => ({ id: "c" + ++n, excerptId: "x", claimId: null, title: "Synthetic page", citation: url, quote, ...extra });
const draft = (output, citations, extra = {}) => ({ id: output, output, version: 1, dependencies: [], citations, ...extra });
const run = (...candidates) => ({ steps: [], candidates });
const claim = (id, text, status = "open", sourceId = "s1") => ({ id, sourceId, text, status });
const research = (claims = [], sources = [{ id: "s1", kind: "url", value: url }]) => ({ sources, claims });
const brief = (list) => list.map(({ quote, usedBy, state, claimId, newSource }) => [quote, usedBy.join(), state, claimId, newSource]);

test("each quote appears once with every draft that uses it", () => {
  const list = citedQuotes(run(draft("Brief", [cite("A fact."), cite("B fact.")]), draft("Post", [cite("B fact.")]), draft("Video", [cite("B fact."), cite("B fact.", { citation: other })])), research([], []));
  assert.deepEqual(brief(list), [["A fact.", "Brief", "new", null, true], ["B fact.", "Brief,Post,Video", "new", null, true], ["B fact.", "Video", "new", null, true]]);
  assert.deepEqual(list.map((q) => q.citation), [url, url, other]);
});

test("a quote inside a longer one of the same source needs no tick of its own", () => {
  const list = citedQuotes(run(draft("Brief", [cite("It is 36 hours long.")]), draft("Post", [cite("is 36 hours")]), draft("Video", [cite("is 36 hours", { citation: other })])), research());
  assert.deepEqual(brief(list), [["It is 36 hours long.", "Brief,Post", "new", null, false], ["is 36 hours", "Video", "new", null, true]]);
  // A longer quote only the script needs must not hold back the Post.
  const apart = citedQuotes(run(draft("Brief", [cite("is 36 hours")]), draft("Post", []), draft("Video", [cite("It is 36 hours long.")])), research());
  assert.deepEqual(apart.map((q) => [q.quote, q.usedBy.join()]), [["is 36 hours", "Brief"], ["It is 36 hours long.", "Video"]]);
});

test("only the newest valid version of a draft counts", () => {
  const old = draft("Post", [cite("Old.")]), dropped = draft("Post", [cite("Dropped.")], { dependencies: ["gone"] });
  const list = citedQuotes({ steps: [{ key: "gone", invalidated: true }], candidates: [draft("Brief", [cite("Fact.")]), old, draft("Post", [cite("New.")]), dropped] }, research());
  assert.deepEqual(list.map((q) => q.quote), ["Fact.", "New."]);
});

test("claims the topic holds decide the state", () => {
  const state = (claims, quote = cite("36 hours")) => brief(citedQuotes(run(draft("Brief", [quote])), research(claims)))[0];
  assert.deepEqual(state([claim("k1", "It takes 36 hours.", "verified")]), ["It takes 36 hours.", "Brief", "verified", "k1", false]);
  assert.deepEqual(state([claim("k1", "It takes 36 hours.")]), ["It takes 36 hours.", "Brief", "open", "k1", false]);
  assert.deepEqual(state([claim("k1", "It takes 36 hours.", "disputed")]), ["It takes 36 hours.", "Brief", "disputed", "k1", false]);
  assert.deepEqual(state([claim("k1", "36 hours", "disputed"), claim("k2", "36 hours", "verified")])[2], "disputed", "a dispute is settled in Research first");
  assert.deepEqual(state([claim("k1", "36 hours", "disputed"), claim("k2", "It is false that it takes 36 hours.", "verified")])[2], "disputed");
  assert.deepEqual(state([claim("k1", "36 hours", "verified"), claim("k2", "Not 36 hours.", "disputed")])[2], "verified", "a dispute about other words changes nothing");
  assert.deepEqual(state([claim("k1", "36 hours"), claim("k2", "Never 36 hours.", "verified")])[2], "open", "the claim with these exact words decides");
  assert.deepEqual(state([claim("k1", "36 hours", "verified", "s2")])[2], "new", "another source proves nothing");
  // A quote bound to a claim is never covered by its twin.
  const bound = cite("36 hours", { claimId: "k1" });
  assert.deepEqual(state([claim("k1", "36 hours", "disputed"), claim("k2", "36 hours", "verified")], bound).slice(2, 4), ["disputed", "k1"]);
  assert.deepEqual(state([claim("K1", "36 hours now"), claim("k2", "36 hours", "verified")], bound).slice(0, 4), ["36 hours now", "Brief", "open", "K1"]);
});

test("two quotes of one claim are one entry, and a long quote cannot become a claim", () => {
  const list = citedQuotes(run(draft("Brief", [cite("One."), cite("Two.")]), draft("Post", [cite("x".repeat(1001))])), research([claim("k1", "One. Two.")]));
  assert.deepEqual(list.map((q) => [q.claimId, q.state, q.usedBy.join()]), [["k1", "open", "Brief"], [null, "long", "Post"]]);
  const typed = (value) => citedQuotes(run(draft("Brief", [cite("A.", { citation: value })])), research())[0].state;
  assert.deepEqual([typed("Book, page 3"), typed("b".repeat(1001)), typed("https://example.com/" + "c".repeat(1500)), typed("https://example.com/" + "c".repeat(2100))], ["new", "long", "new", "long"]);
  assert.deepEqual(["https://example.com/a", "http://user:pw@example.com", "javascript:alert(1)", "https://exa mple.com", "Book"].map(sourceKind), ["url", "citation", "citation", "citation", "citation"]);
});

test("a quote says whether the current brief holds it", () => {
  const list = citedQuotes(run(draft("Brief", [cite("One.")]), draft("Post", [cite("Two.")])), research([claim("K1", "One.", "verified"), claim("k2", "Two.", "verified")]), new Set(["k1"]));
  assert.deepEqual(list.map((q) => q.inBrief), [true, false]);
});
