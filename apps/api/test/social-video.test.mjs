import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";
import { StudioRunner } from "../dist/modules/topics/studio-runner.js";
import { archive, recover } from "../dist/modules/social/archive.js";
import { trimVtt, editSettings } from "../dist/modules/social/video.js";
import { reviewFixture } from "./studio-review-cases.mjs";
delete process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_SOCIAL_OWNER_KEY;
delete process.env.VEYRA_SOCIAL_LIVE;
const edit = { ratio: "original", fit: "contain", start: 0, end: 0, cover: 0 };
async function setup(t) {
  const app = await createApp();
  t.mock.method(app.get(StudioRunner), "onModuleInit", () => {});
  await app.init();
  t.after(() => app.close());
  const store = app.get(TOPIC_STORE),
    api = app.getHttpAdapter().getInstance();
  async function post(url, payload) {
    return (await api.inject({ method: "POST", url, payload })).json();
  }
  const read = async () => (await api.inject("/social")).json().data;
  const change = async (change) =>
    post("/social", { version: (await read()).version, change });
  await change({ op: "brand", name: "Garden" });
  for (const network of ["instagram", "facebook", "tiktok", "x"])
    await change({
      op: "account",
      brand: "Garden",
      network,
      name: "Test " + network,
      language: "English",
    });
  const variants = (await read()).accounts.map((a) => ({
    account: a.id,
    text: "Mint for " + a.network,
    at: new Date(Date.now() + 3600000).toISOString(),
  }));
  const plan = {
    op: "plan",
    title: "Video test",
    campaign: "Mint",
    variants,
    schedule: false,
  };
  return { change, read, post, store, plan };
}
test("one production topic for four draft variants, no work or scheduling on creation", async (t) => {
  const { change, store, plan, read } = await setup(t);
  const result = await change({ ...plan, video: { style: "Simple" } });
  assert.equal(result.ret, 0);
  const { posts } = result.data;
  assert.equal(posts.length, 4);
  assert.equal(new Set(posts.map((p) => p.production.topic)).size, 1);
  assert.equal((await store.list()).length, 1);
  assert.equal(await store.readRun(posts[0].production.topic), null);
  assert.notEqual(
    (await change({ op: "schedule", ids: posts.map((p) => p.id) })).ret,
    0,
  );
  assert.notEqual(
    (await change({ ...plan, video: { style: "Simple" }, schedule: true })).ret,
    0,
  );
  assert.equal((await read()).posts.length, 4);
});
test("AI Studio promotion requires separate cut review, exact rendition and current approval", async (t) => {
  const { store, plan, change, post, read } = await setup(t);
  const h = await reviewFixture(store);
  await h.save();
  await h.approve();
  const draft = await change({ ...plan, video: { topic: h.topic.id } });
  const id = draft.data.posts[0].id;
  const preview = () => post("/social/video", { id, edit });
  assert.notEqual((await preview()).ret, 0);
  await h.approveCut();
  const result = await preview();
  assert.equal(result.ret, 0);
  const { cut, base64 } = result.data;
  assert.equal(base64, h.artifacts.mp4);
  const approve = { op: "approveVideo", id, confirmed: true, cut };
  assert.notEqual(
    (await change({ ...approve, cut: { ...cut, digest: "0".repeat(64) } })).ret,
    0,
  );
  assert.equal((await change(approve)).ret, 0);
  const board = (await change({ op: "schedule", ids: [id] })).data;
  assert.equal(board.posts.filter((p) => p.state === "scheduled").length, 1);
  assert.ok(!board.posts[0].dispatch);
  const restored = recover(
    JSON.parse(
      JSON.stringify(
        archive(
          {
            brands: board.brands,
            accounts: board.accounts,
            posts: board.posts,
            inbox: board.inbox,
            version: board.version,
          },
          () => undefined,
        ),
      ),
    ),
  );
  assert.deepEqual(restored.posts[0].production.cut, cut);
  await store.setClaimStatus(h.topic.id, h.claim.id, "disputed");
  assert.ok((await read()).stale.includes(id));
  assert.notEqual((await preview()).ret, 0);
});
test("video uploads resume and repeated chunks do not duplicate media", async (t) => {
  const { store, change, post, plan } = await setup(t);
  const topic = (await change({ ...plan, video: { style: "Color" } })).data
    .posts[0].production.topic;
  const split = 1024 * 1024;
  const bytes = Buffer.concat([
    Buffer.from("0000ftypmp42Synthetic"),
    Buffer.alloc(split),
  ]);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const upload = (offset) =>
    post("/social/upload", {
      name: "sample.mp4",
      digest,
      offset,
      topic,
      rights: "Synthetic",
      approved: true,
      size: bytes.length,
      chunk: bytes
        .subarray(offset, offset ? undefined : split)
        .toString("base64"),
    });
  assert.equal((await upload(0)).data.offset, split);
  assert.equal((await upload(0)).data.offset, split);
  const file = (await upload(split)).data.file;
  assert.equal((await upload(0)).data.file.id, file.id);
  assert.deepEqual(await store.readMediaBytes(topic, file.id), bytes);
  assert.equal((await store.listMedia(topic)).length, 1);
});
test("trimmed subtitles are clipped and rebased", () => {
  assert.match(
    trimVtt("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nSample", {
      ...edit,
      placement: "top",
    }),
    /line:10%/,
  );
  assert.throws(() => editSettings({ ...edit, ratio: "invalid" }));
  assert.equal(
    trimVtt(
      "WEBVTT\n\n00:00:01.000 --> 00:00:03.500\nMint\n\n00:00:04.000 --> 00:00:05.000\nLater",
      { ...edit, start: 2, end: 3 },
    ),
    "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nMint\n",
  );
});
