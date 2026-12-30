import test from "node:test";
import assert from "node:assert/strict";
import {
  initial,
  simulate,
  replay,
  metrics,
  totals,
  recommend,
  rewrite,
  hour,
  day,
  start,
  localTime,
  toTime,
} from "../app/social/demo/simulation.ts";
const post = {
  op: "post",
  accounts: [1, 2, 3, 5, 7],
  at: start + hour,
  copy: "Demo copy",
  scenario: "normal",
};
const advance = (ms) => ({ op: "advance", ms });
test("P1 accounts stay independent and a paused destination rejects the entire batch", () => {
  const b = initial();
  assert.equal(b.accounts.length, 8);
  assert.throws(() =>
    simulate(b, { op: "add", network: "x", name: "terrace" }),
  );
  const added = simulate(b, {
    op: "add",
    network: "facebook",
    name: "Practice",
  });
  assert.equal(added.accounts.length, 9);
  assert.equal(b.accounts.length, 8);
  const paused = simulate(b, { op: "pause", id: 2 });
  assert.throws(() => simulate(paused, post));
  assert.equal(paused.posts.length, 96);
  assert.throws(() => simulate(b, { ...post, accounts: [1, 1] }));
  assert.throws(() => simulate(b, { ...post, at: start - 1 }));
  assert.equal(toTime(localTime(start)), start);
});
test("P2 multi-channel schedule, automatic retry and replay match a single clock jump", () => {
  const commands = [{ ...post, scenario: "throttle" }, advance(hour)];
  const waiting = replay(commands);
  const rows = (b) => b.posts.filter((p) => !p.sample);
  assert.equal(rows(waiting).length, 5);
  assert.ok(
    rows(waiting).every((p) => p.state === "retrying" && p.attempts === 1),
  );
  const done = simulate(waiting, advance(hour));
  assert.ok(
    rows(done).every(
      (p) => p.published === start + 2 * hour && p.attempts === 2,
    ),
  );
  assert.deepEqual(
    simulate(done, advance(day)).posts,
    replay([commands[0], advance(day)]).posts,
  );
  assert.throws(() => simulate(done, { op: "retry", id: 97 }));
  assert.throws(() => replay([{ op: "dispatch" }]));
});
test("P2 pause prevents catch-up, cancellation is final, manual retry is explicit", () => {
  const b = replay([
    { ...post, scenario: "fail" },
    { op: "pause", id: 1 },
    { op: "cancel", id: 98 },
    advance(day),
  ]);
  assert.equal(b.posts[96].state, "scheduled");
  const resumed = simulate(b, { op: "pause", id: 1 });
  assert.equal(resumed.posts[96].state, "failed");
  assert.equal(resumed.posts[97].state, "cancelled");
  assert.throws(() => simulate(resumed, { op: "retry", id: 98 }));
  const sent = simulate(resumed, { op: "retry", id: 99 });
  assert.equal(sent.posts[98].attempts, 2);
  assert.equal(sent.posts[98].published, b.now);
});
test("P3 time-dependent growth and simulated replies do not change earlier outcomes", () => {
  const b = replay([post, advance(hour)]);
  const p = b.posts.at(-1);
  const reply = { op: "reply", id: p.id, copy: "Thanks" };
  assert.throws(() => simulate(b, reply));
  const dayOne = metrics(p, b.now + day);
  assert.ok(dayOne.comments && dayOne.follows);
  assert.ok(metrics(p, b.now + day * 7).views > dayOne.views);
  assert.deepEqual(metrics(p, b.now + day * 9, 24), dayOne);
  const next = simulate(simulate(b, advance(day)), reply);
  assert.equal(next.posts.at(-1).reply, "Thanks");
  assert.throws(() => simulate(next, reply));
  assert.equal(p.reply, undefined);
});
test("P4 only completed cohorts contribute and rates use aggregate views", () => {
  const b = replay([post, advance(day), advance(hour)]);
  const rows = b.posts.filter((p) => !p.sample);
  const a = totals(rows, b.now, 24);
  assert.equal(a.count, 5);
  assert.equal(a.rate, (100 * (a.likes + a.comments)) / a.views);
  assert.equal(totals(rows, b.now, 168).rate, undefined);
  assert.equal(totals(rows, b.now + 7 * day, 168).count, 5);
});
test("P5 nearest neighbors adapt to account outcomes and suppress missing cohorts", () => {
  const b = initial();
  const rec = recommend(b, 1);
  assert.ok(rec.error < rec.baseline);
  assert.equal(rec.q, true);
  assert.equal(rec.pm, true);
  assert.equal(recommend(b, 2).q, false);
  assert.equal(recommend(b, 3).pm, false);
  assert.equal(recommend(b, 9), undefined);
  assert.match(rewrite("Plant mint.", rec.q), /\?\nPlant mint\./);
  const next = simulate(b, { ...post, at: start });
  assert.deepEqual(recommend(next, 1), rec);
  assert.equal(recommend(simulate(next, advance(day)), 1).n, 13);
  b.posts.shift();
  assert.equal(recommend(b, 1), undefined);
});

test("an automatic retry never overwrites a reserved time on that account", () => {
  const b = replay([
    { ...post, accounts: [1], scenario: "throttle" },
    { ...post, accounts: [1], at: start + 2 * hour },
    advance(hour),
    advance(hour),
  ]);
  assert.equal(b.posts[96].state, "failed");
  assert.equal(b.posts[97].state, "published");
  assert.throws(() => simulate(b, { op: "retry", id: 97 }), /occupies/);
  assert.equal(
    simulate(simulate(b, advance(hour)), { op: "retry", id: 97 }).posts[96]
      .state,
    "published",
  );
});
