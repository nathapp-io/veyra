// SPEC-029: what waits for the creator, and the page that lists it. The built
// studio runs on a free loopback port with every API request intercepted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { waiting } from "../app/review/waiting.ts";
import { both, post, video } from "./outputs-browser.mjs";

const topic = both(70, "Synthetic topic", "Color");
const head = (extra = {}) => ({ version: 2, status: "Draft", needsReview: false, ...extra });
const board = (extra = {}) => head({ status: "Approved", storyboard: true, previewReady: true, cut: { id: "cut-1", status: null }, ...extra });
const run = (extra = {}) => ({ status: "review", post: true, video: true, mark: "1.4", ...extra });
const row = (extra = {}, id = topic.id) => ({ id, hasSource: true, verified: true, brief: 1, Post: null, Video: null, ...extra });
const list = (extra, t = topic) => waiting([t], new Map([[t.id, row(extra, t.id)]]));
const brief = (rows) => rows.map(({ group, text, href }) => [group, text, new URLSearchParams(href.slice(2)).get("section")]);

test("R1 each state asks for one decision in the right place", () => {
  const cases = [
    [{ run: run({ status: "blocked", post: false, video: false, example: true }) }, [["Check the example", "The draft run asks if its example fits", "studio"]]],
    [{ Post: head({ needsReview: true, status: "Approved" }) }, [["Recheck evidence", "Evidence behind Post r2 changed", "brief"]]],
    [{ Post: head({ needsReview: true }), Video: board({ needsReview: true }) }, [["Recheck evidence", "Evidence behind Post r2 and script r2 changed", "brief"]]],
    [{ openClaims: 1 }, [["Verify claims", "1 claim to check", "research"]]],
    [{ openClaims: 3 }, [["Verify claims", "3 claims to check", "research"]]],
    [{ run: run() }, [["Save a draft", "A Post and a script are drafted, not saved yet", "studio"]]],
    [{ run: run({ video: false }) }, [["Save a draft", "A Post is drafted, not saved yet", "studio"]]],
    [{ Post: head({ status: "Approved" }), run: run() }, [["Save a draft", "A script is drafted, not saved yet", "studio"]]],
    [{ Post: head() }, [["Review a post or script", "Post r2 is saved, not reviewed yet", "post"]]],
    [{ Video: head({ status: "In review" }) }, [["Review a post or script", "Script r2 waits for your decision", "video"]]],
    [{ Video: board() }, [["Review a cut", "The cut of script r2 is ready to watch", "preview"]]],
    [{ Post: head({ status: "Changes requested" }) }, [["Make requested changes", "You asked for changes to Post r2", "post"]]],
    [{ Video: board({ cut: { id: "c", status: "Changes requested" } }) }, [["Make requested changes", "You asked for changes to the cut of script r2", "preview"]]],
    [{ run: run({ status: "blocked", post: false, video: false }) }, [["Look at a stopped run", "The draft run stopped and needs you", "studio"]]],
    [{ run: run({ status: "failed", video: false }) }, [["Look at a stopped run", "The draft run stopped and needs you", "studio"]]],
    [{ Post: head({ status: "Approved" }), run: run({ status: "blocked", held: true }) }, [["Look at a stopped run", "The draft run stopped and needs you", "studio"]]],
  ];
  for (const [extra, expected] of cases) assert.deepEqual(brief(list(extra)), expected, JSON.stringify(extra));
});

test("R1 work that needs nobody is not listed", () => {
  for (const extra of [
    {}, { run: run({ status: "queued" }) }, { run: run({ status: "running" }) }, { run: run({ status: "stopped" }) }, { run: run({ status: "approved" }) },
    { Post: head({ status: "Approved" }), Video: board({ cut: { id: "c", status: "Approved" } }) },
    { Post: head({ status: "Approved" }), Video: head({ status: "Approved" }), run: run({ status: "blocked", held: true }) },
    { Post: head({ status: "Approved" }), Video: head({ status: "Approved" }), run: run() },
  ])
    assert.deepEqual(list(extra), [], JSON.stringify(extra));
  // A cut cannot be decided before its script is approved.
  for (const status of ["Draft", "In review", "Changes requested"])
    assert.ok(!list({ Video: board({ status }) }).some((item) => item.group === "Review a cut" || /cut/.test(item.text)));
  // A run stopped for its own reasons still counts beside saved work.
  assert.equal(list({ Post: head({ status: "Approved" }), Video: head({ status: "Approved" }), run: run({ status: "blocked" }) }).length, 1);
});

test("R1 only the outputs of the format count", () => {
  const p = post(71, "Post only"), v = video(72, "Video only");
  assert.deepEqual(brief(list({ run: run() }, p)), [["Save a draft", "A Post is drafted, not saved yet", "studio"]]);
  assert.deepEqual(brief(list({ run: run() }, v)), [["Save a draft", "A script is drafted, not saved yet", "studio"]]);
  assert.deepEqual(list({ Post: head({ status: "Approved" }), run: run({ status: "blocked", held: true }) }, p), []);
});

test("R1 groups keep their order and topics keep the library's", () => {
  const other = both(73, "Second");
  const rows = new Map([
    [topic.id, row({ openClaims: 1, Post: head(), Video: board() })],
    [other.id, row({ openClaims: 2, run: run({ status: "blocked", post: false, video: false }) }, other.id)],
  ]);
  const items = waiting([topic, other, both(74, "No row")], rows);
  assert.deepEqual(items.map((item) => [item.group, item.title]), [
    ["Verify claims", "Synthetic topic"], ["Verify claims", "Second"], ["Review a post or script", "Synthetic topic"],
    ["Review a cut", "Synthetic topic"], ["Look at a stopped run", "Second"]]);
  assert.equal(items[0].href, "/?topic=" + topic.id + "&section=research");
  assert.equal(new Set(items.map((item) => item.key)).size, items.length);
});

test("R3 a key changes with what it asks about and holds no title", () => {
  const key = (extra) => list(extra)[0].key;
  for (const [a, b] of [
    [{ openClaims: 1 }, { openClaims: 2 }], [{ Post: head() }, { Post: head({ version: 3 }) }], [{ Post: head() }, { Post: head({ status: "In review" }) }],
    [{ Video: board() }, { Video: board({ cut: { id: "cut-2", status: null } }) }], [{ run: run() }, { run: run({ mark: "1.5" }) }],
    [{ run: run({ status: "blocked" }) }, { run: run({ status: "blocked", mark: "2.1" }) }],
    [{ Post: head({ needsReview: true }) }, { Post: head({ needsReview: true, version: 3 }) }],
  ]) {
    assert.notEqual(key(a), key(b), JSON.stringify(b));
    assert.equal(key(a), key({ ...a, verified: false }));
    assert.doesNotMatch(key(a), /Synthetic/);
  }
});
