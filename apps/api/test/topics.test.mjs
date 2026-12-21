import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { createApp } from "../dist/app-wiring.js";

test("topic backlog via Fastify", async (t) => {
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const server = app.getHttpAdapter().getInstance();
  const events = [];
  app.get(EventEmitter2).on("topic.created", (e) => events.push(e));
  const post = (payload) =>
    server.inject({ method: "POST", url: "/topics", payload });
  assert.equal((await server.inject("/liveness")).json().data.status, "ok");
  for (const payload of [
    { title: " ", format: "Post" },
    { title: "A", format: "Video" },
    { title: "A", format: "Both", style: "Unknown" },
    { title: "A", format: "Other" },
  ]) {
    assert.equal((await post(payload)).statusCode, 400);
  }
  const created = [];
  for (const format of ["Post", "Video", "Both"]) {
    const res = await post({ title: "  Example  ", format, style: "Color" });
    assert.equal(res.statusCode, 201);
    const topic = res.json().data;
    assert.equal(topic.title, "Example");
    assert.equal(topic.style, format === "Post" ? undefined : "Color");
    created.push(topic);
  }
  assert.deepEqual(
    events,
    created.map(({ id }) => ({ id })),
  );
  assert.deepEqual(
    (await server.inject("/topics")).json().data,
    created.reverse(),
  );
});
