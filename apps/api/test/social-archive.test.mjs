import test from "node:test";
import assert from "node:assert/strict";
import { archive, recover } from "../dist/modules/social/archive.js";
import { sample } from "./social-fixture.mjs";
test("social backup strips permissions, restores paused and preserves ambiguous attempts", () => {
  const source = sample(),
    saved = JSON.stringify(archive(source, () => "101"));
  assert.doesNotMatch(saved, /private-|dispatch/);
  const b = recover(JSON.parse(saved));
  assert.ok(b.accounts.every((a) => a.paused && a.restoredIdentity === "101"));
  assert.notEqual(b.accounts[0].id, "a0");
  assert.deepEqual(
    b.groups[0].ids,
    b.accounts.slice(0, 5).map((a) => a.id),
  );
  assert.equal(b.inbox[0].account, b.posts[2].account);
  assert.equal(b.inbox[0].delivery.state, "unknown");
  assert.deepEqual(
    b.posts.map((p) => p.state),
    ["paused", "paused", "paused", "recorded"],
  );
  assert.deepEqual(
    b.posts.map((p) => p.dispatch?.state),
    [undefined, "uncertain", "uncertain", undefined],
  );
  assert.deepEqual(b.posts[3].metrics, source.posts[3].metrics);
  assert.deepEqual(b.charges, source.charges);
  assert.equal(source.posts[0].dispatch.state, "queued");
  assert.equal(
    recover(archive(b, () => undefined)).posts[1].dispatch.state,
    "uncertain",
  );
});
test("invalid archives fail closed", () => {
  const data = archive(sample(), () => undefined);
  data.payload.board.posts[0].title = "edited";
  assert.throws(() => recover(data));
  for (const change of [
    (b) => b.accounts.push(b.accounts[0]),
    (b) => (b.posts[0].url = "javascript:alert(1)"),
    (b) => (b.inbox[0].postId = "p0"),
    (b) => b.groups[0].ids.push("a5"),
    (b) => (b.accounts[0].token = "secret"),
    (b) => b.posts[2].metrics.push({ hours: 24, views: -1, interactions: 0 }),
  ]) {
    const b = sample();
    change(b);
    assert.throws(() => archive(b, () => undefined));
  }
});
