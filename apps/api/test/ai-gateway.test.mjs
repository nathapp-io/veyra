import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AiService } from "../dist/modules/ai/ai.service.js";
import { createStudioCompletion } from "../dist/modules/ai/studio-writing.js";

const PAIR = { provider: "opencode-go", modelId: "deepseek-v4.1-flash" };
const KEY = "synthetic-gateway-key";

/** A local stand-in for the gateway, driven by the real Nax-AI package. */
async function withGateway(run, { reply = "OK", url, path = "/p/opencode-go", key = `${KEY}\n`, redirect } = {}) {
  const requests = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      requests.push({ url: request.url, headers: request.headers, body: JSON.parse(body) });
      if (redirect && request.url.startsWith("/p/")) {
        response.writeHead(307, { location: "/redirected" }).end();
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta, finish_reason) => `data: ${JSON.stringify({
        id: "synthetic", object: "chat.completion.chunk", created: 1, model: PAIR.modelId,
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
      response.end(`${chunk({ role: "assistant", content: reply }, null)}${chunk({}, "stop")}data: [DONE]\n\n`);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const directory = mkdtempSync(join(tmpdir(), "veyra-gateway-"));
  const keyFile = join(directory, "key");
  if (key !== null) writeFileSync(keyFile, key, { mode: 0o600 });
  const values = {
    VEYRA_AI_PAIRS: JSON.stringify([PAIR]),
    VEYRA_AI_GATEWAY_URL: url ?? `http://127.0.0.1:${server.address().port}${path}`,
    VEYRA_AI_GATEWAY_KEY_FILE: keyFile,
  };
  const before = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  Object.assign(process.env, values);
  try {
    await run(new AiService(), requests);
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(directory, { recursive: true });
  }
}

function assertRouted(request) {
  assert.equal(request.url, "/p/opencode-go/chat/completions");
  assert.equal(request.headers.authorization, `Bearer ${KEY}`);
  assert.match(request.headers["x-opencode-session"], /^[0-9a-f-]{36}$/);
  assert.equal(request.body.model, PAIR.modelId);
}

test("the connection test reaches the configured gateway with its key and a session", async () => {
  await withGateway(async (service, requests) => {
    assert.deepEqual(await service.test(PAIR), { connected: true });
    assert.equal(requests.length, 1);
    assertRouted(requests[0]);
  });
});

test("suggestions, post drafts and studio writing use the same gateway", async () => {
  await withGateway(async (service, requests) => {
    assert.deepEqual(await service.suggest({ ...PAIR, kind: "topic", prompt: "Synthetic" }), { items: ["One"] })
    await service.draftPost({ ...PAIR, prompt: "Synthetic" });
    const written = await createStudioCompletion(service)({ ...PAIR, prompt: "Synthetic" });
    assert.equal(written.text, '["One"]');
    assert.equal(requests.length, 3);
    requests.forEach(assertRouted);
    assert.equal(new Set(requests.map((r) => r.headers["x-opencode-session"])).size, 3);
  }, { reply: '["One"]' });
});

test("a longer gateway path is kept", async () => {
  await withGateway(async (service, requests) => {
    assert.deepEqual(await service.test(PAIR), { connected: true });
    assert.equal(requests[0].url, "/proxy/p/opencode-go/openai/v1/chat/completions");
  }, { path: "/proxy/p/opencode-go/openai/v1/" });
});

test("a gateway redirect fails and the prompt is not sent on", async () => {
  await withGateway(async (service, requests) => {
    await assert.rejects(service.test(PAIR), (error) => error.message === "Connection test failed");
    assert.deepEqual(requests.map((request) => request.url), ["/p/opencode-go/chat/completions"]);
  }, { redirect: true });
});

for (const [name, options] of [
  ["another provider's address", { path: "/p/opencode-go-other" }],
  ["a missing key file", { key: null }],
  ["an empty key file", { key: "\n" }],
  ["a key with inner whitespace", { key: "one two" }],
  ["plain HTTP to another host", { url: "http://gateway.example/p/opencode-go" }],
  ["credentials in the address", { url: "http://user:secret@127.0.0.1:1/p/opencode-go" }],
  ["a malformed address", { url: "not a url" }],
]) {
  test(`${name} fails with the generic error and sends nothing`, async () => {
    await withGateway(async (service, requests) => {
      const originalFetch = globalThis.fetch;
      let sent = 0;
      globalThis.fetch = async () => { sent += 1; throw new Error("unexpected request"); };
      try {
        await assert.rejects(service.test(PAIR), (error) => error.message === "Connection test failed");
      } finally {
        globalThis.fetch = originalFetch;
      }
      assert.equal(sent, 0);
      assert.equal(requests.length, 0);
    }, options);
  });
}
