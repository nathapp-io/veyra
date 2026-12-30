import test from "node:test";
import assert from "node:assert/strict";
import { changeBoard } from "../dist/modules/social/board.js";
import { archive, recover } from "../dist/modules/social/archive.js";
import { findMatches } from "../dist/modules/social/ideas.js";
import { sample } from "./social-fixture.mjs";
import { createApp } from "../dist/app-wiring.js";

delete process.env.VEYRA_DATABASE_URL;
for (const key of Object.keys(process.env))
  if (key.startsWith("VEYRA_SOCIAL_")) delete process.env[key];
const propose = {
  op: "propose",
  account: "a0",
  seed: "Urban gardening",
  audience: "First-time gardeners",
};
test("five distinct angles, defensive model parsing and account-scoped archive recovery", () => {
  const b = changeBoard(sample(), propose);
  assert.equal(b.ideas.length, 5);
  const rows = b.ideas.map((i) => i.proposal);
  assert.equal(new Set(rows.map((i) => i.title)).size, 5);
  for (const response of [
    "not JSON",
    "null",
    JSON.stringify(rows.slice(1)),
    JSON.stringify(rows.map(() => rows[0])),
    ...["minutes", "title", "sources", "token"].map((key) =>
      JSON.stringify([{ ...rows[0], [key]: null }, ...rows.slice(1)]),
    ),
  ])
    assert.throws(() => changeBoard(b, { ...propose, response }));
  assert.throws(() => changeBoard(b, { ...propose, account: "missing" }));
  const generated = changeBoard(b, {
    ...propose,
    response: JSON.stringify(rows),
  });
  const id = generated.ideas[0].id;
  const edited = changeBoard(generated, {
    op: "editIdea",
    id,
    proposal: { ...rows[0], title: "Updated idea" },
  });
  const rejected = changeBoard(edited, { op: "rejectIdea", id });
  assert.throws(() => changeBoard(rejected, { op: "acceptIdea", id }));
  const restored = recover(archive(rejected, () => undefined));
  const idea = restored.ideas[0];
  assert.equal(idea.origin, "model");
  assert.equal(idea.account, restored.accounts[0].id);
  assert.equal(idea.original.title, rows[0].title);
  assert.equal(idea.proposal.title, "Updated idea");
  assert.ok(idea.editedAt);
  assert.equal(idea.status, "rejected");
  assert.equal(idea.topic, undefined);
  assert.equal(restored.posts.length, b.posts.length);
});
test("normalized archived titles block repeats and similar active titles warn", () => {
  const b = changeBoard(sample(), propose);
  const title = b.ideas[0].proposal.title;
  const matches = findMatches(
    b,
    [{ title: title + " Today", id: "near" }],
    [{ title: title.toUpperCase() + "!", id: "old" }],
  );
  assert.equal(matches[0].exact, true);
  assert.equal(matches[0].archived, true);
  assert.equal(
    findMatches(b, [{ title: title + " Today", id: "near" }], [])[0].exact,
    false,
  );
});
test("account review creates one blank draft without research, revisions or delivery", async (t) => {
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const api = app.getHttpAdapter().getInstance();
  const change = async (version, change) =>
    api.inject({
      method: "POST",
      url: "/social",
      payload: { version, change },
    });
  let b = (await change(0, { op: "brand", name: "Lab" })).json().data;
  b = (
    await change(b.version, {
      op: "account",
      network: "instagram",
      name: "Test",
      brand: "Lab",
      language: "English",
    })
  ).json().data;
  const command = { ...propose, account: b.accounts[0].id };
  b = (await change(b.version, command)).json().data;
  const id = b.ideas[2].id;
  const accept = { op: "acceptIdea", id, style: "Simple" };
  const result = await Promise.all([
    change(b.version, accept),
    change(b.version, accept),
  ]);
  assert.deepEqual(result.map((r) => r.statusCode).sort(), [200, 409]);
  b = (await api.inject("/social")).json().data;
  const topic = b.ideas[2].topic;
  assert.ok(topic);
  assert.equal(b.posts.length, 0);
  const topics = (await api.inject("/topics")).json().data;
  assert.deepEqual(topics, [
    {
      id: topic,
      title: b.ideas[2].proposal.title,
      format: "Video",
      style: "Simple",
    },
  ]);
  assert.deepEqual(
    (await api.inject("/topics/" + topic + "/research")).json().data,
    { sources: [], claims: [] },
  );
  b = (await change(b.version, command)).json().data;
  assert.equal(b.matches[0].topic, topic);
  const denied = await change(b.version, { ...accept, id: b.ideas[2].id });
  assert.match(denied.json().message, /already exists/);
  assert.equal((await api.inject("/topics")).json().data.length, 1);
});
