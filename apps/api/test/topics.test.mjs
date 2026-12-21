import assert from "node:assert/strict";
import net from "node:net";
import test, { after } from "node:test";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { createApp } from "../dist/app-wiring.js";

// The ordinary database-free suite must stay isolated from a developer's
// ambient database configuration: remove it before any application is created
// and put it back when this file is done.
const ambientDatabaseUrl = process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_DATABASE_URL;
after(() => {
  if (ambientDatabaseUrl === undefined) {
    delete process.env.VEYRA_DATABASE_URL;
  } else {
    process.env.VEYRA_DATABASE_URL = ambientDatabaseUrl;
  }
});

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

test("the demo fixture connects to nothing when a database URL is set", async (t) => {
  let connections = 0;
  const destination = net.createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  await new Promise((resolve) => destination.listen(0, "127.0.0.1", resolve));
  const { port } = destination.address();
  process.env.VEYRA_DATABASE_URL = `postgresql://veyra:secret@127.0.0.1:${port}/veyra`;

  const app = await createApp();
  t.after(async () => {
    await app.close();
    delete process.env.VEYRA_DATABASE_URL;
    await new Promise((resolve) => destination.close(resolve));
  });
  await app.init();

  const server = app.getHttpAdapter().getInstance();
  const created = await server.inject({
    method: "POST",
    url: "/topics",
    payload: { title: "A", format: "Post" },
  });
  assert.equal(created.statusCode, 201);
  assert.deepEqual((await server.inject("/topics")).json().data, [
    created.json().data,
  ]);
  assert.equal(
    connections,
    0,
    "the ordinary fixture must not open a connection to VEYRA_DATABASE_URL",
  );
});
