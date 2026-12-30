// Use only with an isolated migrated test database. No provider traffic.
import assert from "node:assert/strict";
import { SocialController } from "../dist/modules/social/social.controller.js";
assert.ok(new URL(process.env.VEYRA_DATABASE_URL).pathname.endsWith("_test"));
delete process.env.VEYRA_SOCIAL_OWNER_KEY;
delete process.env.VEYRA_SOCIAL_LIVE;
delete process.env.VEYRA_AI_GATEWAY_URL;
const pair = { provider: "example", modelId: "example" };
let calls = 0;
const ai = {
  options: () => ({ pairs: [pair] }),
  scheduleDeadline: () => () => {},
  loadSdk: async () => ({
    piProviders: async () => [],
    piProtocols: () => [],
    createClient: () => ({
      model: () => ({}),
      complete: async (_model, request) => {
        calls++;
        assert.equal(request.messages[0].content, "Suggest a time.");
        return { text: "Test Monday.", stopReason: "stop" };
      },
    }),
  }),
};
const api = new SocialController({}, ai);
try {
  await assert.rejects(api.read(), { status: 401 });
  const key = "k".repeat(48);
  process.env.VEYRA_SOCIAL_OWNER_KEY = key;
  await assert.rejects(api.read("Bearer wrong"), { status: 401 });
  const auth = "Bearer " + key;
  const view = (await api.read(auth)).data;
  assert.equal(view.durable, true);
  assert.equal(view.live, false);
  const body = { confirmed: false, prompt: "Suggest a time.", model: pair };
  await assert.rejects(api.suggest(auth, body), { status: 400 });
  assert.equal(calls, 0);
  const reply = await api.suggest(auth, { ...body, confirmed: true });
  assert.equal(reply.data.text, "Test Monday.");
  assert.equal(calls, 1);
  console.log("Owner checks and consent-gated mock model passed.");
} finally {
  await api.onModuleDestroy();
}
