import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test, { after } from "node:test";
import { Logger as NestLogger } from "@nestjs/common";
import { Logger } from "@nathapp/nestjs-logging";
import { createApp } from "../dist/app-wiring.js";
import { AiService } from "../dist/modules/ai/ai.service.js";
import { buildWritingPrompt } from "../dist/modules/ai/writing.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";
import { TopicsService } from "../dist/modules/topics/topics.service.js";

const require = createRequire(import.meta.url);

const PAIRS = [
  { provider: "alpha", modelId: "one" },
  { provider: "beta", modelId: "two" },
];
const CONFIG = JSON.stringify(PAIRS);
const WRITING_FAILURE = { ret: -503, data: "Writing unavailable" };
const STORAGE_FAILURE = { ret: -503, message: "Topic database unavailable" };
const CREDENTIAL_MARKER = "synthetic-credential-marker-4d6e";

// Database-free suites must not pick up a developer's ambient configuration.
const ambientDatabaseUrl = process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_DATABASE_URL;
const ambientPairs = process.env.VEYRA_AI_PAIRS;
const ambientCredential = process.env.ANTHROPIC_API_KEY;
after(() => {
  if (ambientDatabaseUrl === undefined) delete process.env.VEYRA_DATABASE_URL;
  else process.env.VEYRA_DATABASE_URL = ambientDatabaseUrl;
  if (ambientPairs === undefined) delete process.env.VEYRA_AI_PAIRS;
  else process.env.VEYRA_AI_PAIRS = ambientPairs;
  if (ambientCredential === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = ambientCredential;
});

async function withApp(run, options = {}) {
  const rawPairs = options.pairs === undefined ? CONFIG : options.pairs;
  if (rawPairs === null) delete process.env.VEYRA_AI_PAIRS;
  else process.env.VEYRA_AI_PAIRS = rawPairs;
  const app = await createApp();
  try {
    await app.init();
    await run({
      app,
      server: app.getHttpAdapter().getInstance(),
      service: app.get(AiService),
      store: app.get(TOPIC_STORE),
      logger: app.get(Logger),
    });
  } finally {
    await app.close();
  }
}

const postDraft = (server, body) =>
  server.inject({
    method: "POST",
    url: "/ai/draft-post",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify(body),
  });

async function seedBrief(store, options = {}) {
  const topic = { id: options.topicId ?? randomUUID(), title: options.title ?? "Writing topic", format: "Post" };
  await store.insert(topic);
  const sources = options.sources ?? [
    { kind: "url", value: "https://example.org/test", text: "The sample took 3 seconds." },
  ];
  const claims = [];
  for (const [index, entry] of sources.entries()) {
    const source = { id: randomUUID(), kind: entry.kind, value: entry.value };
    await store.addSource(topic.id, source);
    const claim = {
      id: randomUUID(),
      sourceId: source.id,
      text: entry.text ?? `Supported result ${index + 1}`,
      status: "open",
    };
    await store.addClaim(topic.id, claim);
    await store.setClaimStatus(topic.id, claim.id, "verified");
    claims.push(claim);
  }
  const preview = await store.readBrief(topic.id);
  const frozen = await store.freezeBrief(topic.id, {
    direction: options.direction ?? "Explain the test",
    previewToken: preview.previewToken,
  });
  assert.ok(frozen.history, "fixture freeze must succeed");
  const entry = frozen.history[0];
  assert.equal(entry.needsReview, false, "fixture snapshot must be eligible");
  return {
    topicId: topic.id,
    snapshotId: entry.snapshot.id,
    snapshot: entry.snapshot,
    prompt: buildWritingPrompt(entry.snapshot),
    claimIds: claims.map((claim) => claim.id),
  };
}

const draftBody = (brief, overrides = {}) => ({
  provider: "alpha",
  modelId: "one",
  topicId: brief.topicId,
  snapshotId: brief.snapshotId,
  prompt: brief.prompt,
  ...overrides,
});

function stubLoader(service, sdk) {
  const loads = [];
  service.loadSdk = () => {
    loads.push(1);
    return Promise.resolve(sdk);
  };
  return loads;
}

function fakeSdk(handlers = {}) {
  const calls = { providers: [], protocols: 0, client: [], model: [], complete: [] };
  const resolvedModel = { provider: "resolved", model: "resolved-model-marker" };
  const client = {
    async model(provider, modelId) {
      calls.model.push([provider, modelId]);
      if (handlers.model) return handlers.model(provider, modelId);
      return resolvedModel;
    },
    async complete(model, request) {
      calls.complete.push([model, request]);
      if (handlers.complete) return handlers.complete(model, request);
      return { stopReason: "stop", text: handlers.text ?? " Suggested post " };
    },
  };
  const sdk = {
    async piProviders(ids) {
      calls.providers.push([...ids]);
      if (handlers.piProviders) return handlers.piProviders(ids);
      return [{ id: ids[0], apiKey: CREDENTIAL_MARKER }];
    },
    piProtocols() {
      calls.protocols += 1;
      if (handlers.piProtocols) return handlers.piProtocols();
      return { protocols: "synthetic-protocols" };
    },
    createClient(options) {
      calls.client.push(options);
      if (handlers.createClient) return handlers.createClient(options);
      return client;
    },
  };
  return { sdk, calls, resolvedModel, client };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function flush() {
  for (let i = 0; i < 4; i += 1) await settle();
}

async function awaitStage(pending, started) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("request never reached the stalled stage")),
      2000,
    );
  });
  try {
    const reached = await Promise.race([
      started.then(() => true),
      pending.then(() => false),
      guard,
    ]);
    assert.equal(reached, true, "request never reached the stalled stage");
  } finally {
    clearTimeout(timer);
  }
}

async function settledResponse(pending) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("request did not settle after the deadline")),
      2000,
    );
  });
  try {
    return await Promise.race([pending, guard]);
  } finally {
    clearTimeout(timer);
  }
}

function logText(value) {
  if (typeof value === "string") return value;
  if (value instanceof Error) return `${value.message}\n${value.stack ?? ""}`;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function captureDiagnostics(logger) {
  const lines = [];
  const names = ["log", "error", "warn", "debug", "verbose", "fatal", "logWithMeta"];
  const loggerOriginals = new Map();
  for (const name of names) {
    if (typeof logger[name] !== "function") continue;
    loggerOriginals.set(name, Object.getOwnPropertyDescriptor(logger, name));
    logger[name] = (...args) => {
      lines.push(args.map(logText).join(" "));
    };
  }
  const stdoutWrite = process.stdout.write;
  const stderrWrite = process.stderr.write;
  process.stdout.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  process.stderr.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  return {
    lines,
    restore() {
      process.stdout.write = stdoutWrite;
      process.stderr.write = stderrWrite;
      for (const [name, descriptor] of loggerOriginals) {
        if (descriptor) Object.defineProperty(logger, name, descriptor);
        else delete logger[name];
      }
    },
  };
}

test("AC-1 a valid saved brief with stopped completion ' Draft ' answers 200 ret 0 data {text:'Draft'}", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    const fake = fakeSdk({ complete: async () => ({ stopReason: "stop", text: " Draft " }) });
    stubLoader(service, fake.sdk);
    const response = await postDraft(server, draftBody(brief));
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { ret: 0, data: { text: "Draft" } });
  });
});

test("draft-post resolves an uppercase topic UUID in memory just like the brief route", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store, { topicId: "abcdefab-cdef-4abc-8def-abcdefabcdef" });
    const uppercaseId = brief.topicId.toUpperCase();
    assert.notEqual(uppercaseId, brief.topicId, "fixture UUID must contain letters");
    const fake = fakeSdk();
    stubLoader(service, fake.sdk);
    const briefResponse = await server.inject({ method: "GET", url: `/topics/${uppercaseId}/brief` });
    assert.equal(briefResponse.statusCode, 200, briefResponse.body);
    for (const topicId of [brief.topicId, uppercaseId]) {
      const response = await postDraft(server, draftBody(brief, { topicId }));
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(response.json(), { ret: 0, data: { text: "Suggested post" } });
    }
    assert.equal(fake.calls.complete.length, 2);
  });
});

test("AC-2 malformed input and unconfigured pairs answer 400", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    stubLoader(service, fakeSdk().sdk);
    const valid = draftBody(brief);
    const malformed = [
      null,
      [],
      [valid],
      "draft-post",
      7,
      true,
      {},
      { ...valid, extra: true },
      (({ prompt, ...rest }) => rest)(valid),
      { ...valid, provider: 1 },
      { ...valid, modelId: null },
      { ...valid, topicId: 7 },
      { ...valid, snapshotId: null },
      { ...valid, prompt: 7 },
      { ...valid, prompt: " \n\t " },
      { ...valid, topicId: "not-a-uuid" },
      { ...valid, snapshotId: "not-a-uuid" },
      { ...valid, topicId: `${valid.topicId}0` },
      { ...valid, provider: "unknown" },
      { ...valid, provider: "Alpha" },
      { ...valid, modelId: "two" },
      { ...valid, provider: "beta" },
    ];
    for (const body of malformed) {
      const response = await postDraft(server, body);
      assert.equal(response.statusCode, 400, JSON.stringify(body));
    }
  });
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    stubLoader(service, fakeSdk().sdk);
    const response = await postDraft(server, draftBody(brief));
    assert.equal(response.statusCode, 400, response.body);
  }, { pairs: null });
});

test("AC-3 a missing topic answers 404 on the reachable route", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    const fake = fakeSdk();
    const loads = stubLoader(service, fake.sdk);
    const control = await postDraft(server, draftBody(brief));
    assert.equal(control.statusCode, 200, control.body);
    assert.equal(loads.length, 1);
    const missingId = randomUUID();
    const response = await postDraft(server, draftBody(brief, { topicId: missingId }));
    assert.equal(response.statusCode, 404, response.body);
    assert.equal(response.body.includes(missingId), false);
    assert.equal(loads.length, 1, "a missing topic never loads the SDK");
  });
});

test("AC-4 changed prompt, foreign snapshot and newly flagged brief answer 409", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store, { title: "Original" });
    const other = await seedBrief(store, { title: "Other" });
    const flagged = await seedBrief(store, { title: "Flagged" });
    const loads = stubLoader(service, fakeSdk().sdk);

    const changed = await postDraft(server, draftBody(brief, { prompt: `${brief.prompt} ` }));
    assert.equal(changed.statusCode, 409, changed.body);
    const replaced = await postDraft(server, draftBody(brief, { prompt: "Write something else entirely" }));
    assert.equal(replaced.statusCode, 409, replaced.body);

    const foreign = await postDraft(server, draftBody(other, {
      snapshotId: brief.snapshotId,
      prompt: brief.prompt,
    }));
    assert.equal(foreign.statusCode, 409, foreign.body);

    await store.setClaimStatus(flagged.topicId, flagged.claimIds[0], "disputed");
    const flaggedView = await store.readBrief(flagged.topicId);
    assert.equal(flaggedView.history[0].needsReview, true);
    const newlyFlagged = await postDraft(server, draftBody(flagged));
    assert.equal(newlyFlagged.statusCode, 409, newlyFlagged.body);
    assert.equal(loads.length, 0, "conflicts never load the SDK");
  });
});

test("AC-5 input rejections and storage outages keep the AiService.loadSdk count at zero", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store, { title: "Healthy" });
    const other = await seedBrief(store, { title: "Foreign" });
    const flagged = await seedBrief(store, { title: "Flagged" });
    await store.setClaimStatus(flagged.topicId, flagged.claimIds[0], "disputed");
    const fake = fakeSdk();
    const loads = stubLoader(service, fake.sdk);
    const valid = draftBody(brief);

    const rejected = [
      [null, 400],
      [[], 400],
      ["text", 400],
      [7, 400],
      [{}, 400],
      [{ ...valid, extra: true }, 400],
      [{ ...valid, provider: 1 }, 400],
      [{ ...valid, prompt: "   " }, 400],
      [{ ...valid, topicId: "not-a-uuid" }, 400],
      [{ ...valid, provider: "unknown" }, 400],
      [{ ...valid, provider: "beta" }, 400],
      [{ ...valid, modelId: "two" }, 400],
      [draftBody(brief, { topicId: randomUUID() }), 404],
      [draftBody(brief, { prompt: `${brief.prompt} ` }), 409],
      [draftBody(other, { snapshotId: brief.snapshotId, prompt: brief.prompt }), 409],
      [draftBody(flagged), 409],
    ];
    for (const [body, expected] of rejected) {
      const response = await postDraft(server, body);
      assert.equal(response.statusCode, expected, JSON.stringify(body));
      assert.equal(loads.length, 0, JSON.stringify(body));
    }
    assert.deepEqual(fake.calls.providers, []);
    assert.deepEqual(fake.calls.client, []);
    assert.deepEqual(fake.calls.model, []);
    assert.deepEqual(fake.calls.complete, []);

    const originalRead = store.readBrief;
    store.readBrief = async () => {
      throw new Error("synthetic-driver-marker-ac5");
    };
    try {
      const outage = await postDraft(server, valid);
      assert.equal(outage.statusCode, 503, outage.body);
      assert.deepEqual(outage.json(), STORAGE_FAILURE);
      assert.equal(outage.body.includes("synthetic-driver-marker-ac5"), false);
      assert.equal(loads.length, 0, "a storage outage never loads the SDK");
    } finally {
      store.readBrief = originalRead;
    }

    const control = await postDraft(server, valid);
    assert.equal(control.statusCode, 200, control.body);
    assert.equal(loads.length, 1, "the loader counter observes the successful generation");
  });
});

test("AC-6 a spy on validateWriting observes the body, configured pairs and a delegating reader", async () => {
  await withApp(async ({ app, server, service, store }) => {
    const brief = await seedBrief(store);
    const fake = fakeSdk();
    stubLoader(service, fake.sdk);
    const writing = require("../dist/modules/ai/writing.js");
    const topics = app.get(TopicsService);
    const originalValidate = writing.validateWriting;
    const originalRead = topics.readBrief;
    const observed = [];
    const readCalls = [];
    topics.readBrief = function readBrief(id) {
      readCalls.push(id);
      return originalRead.call(this, id);
    };
    writing.validateWriting = async function validateWritingSpy(...args) {
      observed.push(args);
      return originalValidate(...args);
    };
    try {
      const body = draftBody(brief);
      const response = await postDraft(server, body);
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(observed.length, 1);
      const [seenBody, seenPairs, reader] = observed[0];
      assert.deepEqual(seenBody, body);
      assert.deepEqual(seenPairs, service.options().pairs);
      assert.equal(typeof reader, "function");
      assert.deepEqual(readCalls, [brief.topicId]);
      const view = await reader(brief.topicId);
      assert.equal(view.history[0].snapshot.id, brief.snapshotId);
      assert.deepEqual(readCalls, [brief.topicId, brief.topicId]);
    } finally {
      writing.validateWriting = originalValidate;
      topics.readBrief = originalRead;
    }
  });
});

test("AC-7 the fake SDK records the selected pair with zero transport retries", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    const fake = fakeSdk();
    stubLoader(service, fake.sdk);
    const response = await postDraft(server, draftBody(brief, { provider: "beta", modelId: "two" }));
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(fake.calls.providers, [["beta"]]);
    assert.equal(fake.calls.protocols, 1);
    assert.deepEqual(fake.calls.model, [["beta", "two"]]);
    assert.equal(fake.calls.client.length, 1);
    const options = fake.calls.client[0];
    assert.equal(Object.hasOwn(options, "transportRetries"), true);
    assert.equal(options.transportRetries, 0);
    assert.equal(fake.calls.complete.length, 1);
    const [model, request] = fake.calls.complete[0];
    assert.equal(model, fake.resolvedModel);
    assert.deepEqual(request, { messages: [{ role: "user", content: brief.prompt }] });
  });
});

test("AC-8 exactly one completion receives one user message equal to the confirmed prompt including URL and citation", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store, {
      sources: [
        { kind: "url", value: "https://example.org/test", text: "The sample took 3 seconds." },
        { kind: "citation", value: "Lab notes, page 2", text: "A repeat took 4 seconds." },
      ],
    });
    assert.ok(brief.prompt.includes("https://example.org/test"));
    assert.ok(brief.prompt.includes("Lab notes, page 2"));
    const fake = fakeSdk();
    stubLoader(service, fake.sdk);
    const response = await postDraft(server, draftBody(brief));
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(fake.calls.complete.length, 1);
    const [model, request] = fake.calls.complete[0];
    assert.equal(model, fake.resolvedModel);
    assert.deepEqual(Object.keys(request), ["messages"]);
    assert.equal(request.messages.length, 1);
    assert.deepEqual(Object.keys(request.messages[0]), ["role", "content"]);
    assert.equal(request.messages[0].role, "user");
    assert.equal(request.messages[0].content, brief.prompt);
    assert.ok(request.messages[0].content.includes("https://example.org/test"));
    assert.ok(request.messages[0].content.includes("Lab notes, page 2"));
  });
});

test("AC-9 a stopped completion of 4000 Unicode points including emoji succeeds", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    const cases = [
      [` ${"😀".repeat(3998)} `, "😀".repeat(3998)],
      [`A${"😀".repeat(3999)}`, `A${"😀".repeat(3999)}`],
    ];
    for (const [raw, expected] of cases) {
      assert.equal(Array.from(raw).length, 4000, "fixture is exactly 4000 code points");
      const fake = fakeSdk({ complete: async () => ({ stopReason: "stop", text: raw }) });
      stubLoader(service, fake.sdk);
      const response = await postDraft(server, draftBody(brief));
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(response.json(), { ret: 0, data: { text: expected } });
    }
  });
});

test("AC-10 blank, non-string, NUL-bearing, ill-formed and over-4000-point raw text yields 503", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    const cases = [
      ["empty", ""],
      ["spaces", "   "],
      ["whitespace", "\n\t "],
      ["number", 7],
      ["null", null],
      ["undefined", undefined],
      ["object", { text: "Draft" }],
      ["array", ["Draft"]],
      ["boolean", true],
      ["nul", "Draft\0"],
      ["leading nul", "\0Draft"],
      ["lone high surrogate", "\ud800"],
      ["lone low surrogate", "\udfff"],
      ["trailing lone high", "Draft\ud800"],
      ["leading lone low", "\udc00Draft"],
      ["high then non-low", "\ud800\u0041"],
      ["over limit ascii", "x".repeat(4001)],
      ["over limit emoji", "😀".repeat(4001)],
      ["over limit padded", ` ${"x".repeat(4000)}`],
      ["over limit trailing padding", `${"x".repeat(4000)} `],
      ["over limit padded emoji", ` ${"😀".repeat(4000)}`],
    ];
    for (const [name, text] of cases) {
      const fake = fakeSdk({ complete: async () => ({ stopReason: "stop", text }) });
      stubLoader(service, fake.sdk);
      const response = await postDraft(server, draftBody(brief));
      assert.equal(response.statusCode, 503, name);
      assert.deepEqual(response.json(), WRITING_FAILURE, name);
    }
  });
});

test("AC-11 non-stop finish and failures at SDK load, setup, model and completion yield the generic 503", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    const marker = "synthetic-sdk-error-marker-ac11";
    const scenarios = [
      ["loadSdk", () => {
        service.loadSdk = () => Promise.reject(new Error(marker));
      }],
      ["piProviders", () => {
        const fake = fakeSdk({ piProviders: async () => { throw new Error(marker); } });
        stubLoader(service, fake.sdk);
      }],
      ["piProtocols", () => {
        const fake = fakeSdk({ piProtocols: () => { throw new Error(marker); } });
        stubLoader(service, fake.sdk);
      }],
      ["createClient", () => {
        const fake = fakeSdk({ createClient: () => { throw new Error(marker); } });
        stubLoader(service, fake.sdk);
      }],
      ["model", () => {
        const fake = fakeSdk({ model: async () => { throw new Error(marker); } });
        stubLoader(service, fake.sdk);
      }],
      ["complete", () => {
        const fake = fakeSdk({ complete: async () => { throw new Error(marker); } });
        stubLoader(service, fake.sdk);
      }],
      ...["length", "tool_use", "content_filter", "error", "STOP", undefined].map((reason) => [
        `stopReason:${String(reason)}`,
        () => {
          const fake = fakeSdk({ complete: async () => ({ stopReason: reason, text: "Draft" }) });
          stubLoader(service, fake.sdk);
        },
      ]),
    ];
    for (const [name, setup] of scenarios) {
      setup();
      const response = await postDraft(server, draftBody(brief));
      assert.equal(response.statusCode, 503, name);
      assert.deepEqual(response.json(), WRITING_FAILURE, name);
      assert.equal(response.body.includes(marker), false, name);
    }
  });
});

test("AC-12 stalled setup or completion answers the 30000 ms deadline with the generic 503 envelope", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    let milliseconds;
    let fire;
    let cancels = 0;
    service.scheduleDeadline = (ms, callback) => {
      milliseconds = ms;
      fire = callback;
      return () => { cancels += 1; };
    };
    const reached = deferred();
    const gate = deferred();
    const fake = fakeSdk({ piProviders: () => { reached.resolve(); return gate.promise; } });
    stubLoader(service, fake.sdk);
    const pending = postDraft(server, draftBody(brief));
    await awaitStage(pending, reached.promise);
    assert.equal(milliseconds, 30000);
    assert.equal(typeof fire, "function");
    fire();
    const response = await settledResponse(pending);
    assert.equal(response.statusCode, 503, response.body);
    assert.deepEqual(response.json(), WRITING_FAILURE);
    assert.equal(cancels, 1);
    gate.resolve([{ id: brief.topicId, apiKey: CREDENTIAL_MARKER }]);
    await flush();
    assert.equal(fake.calls.complete.length, 0, "late setup resolution never starts completion");
  });

  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    let milliseconds;
    let fire;
    service.scheduleDeadline = (ms, callback) => {
      milliseconds = ms;
      fire = callback;
      return () => {};
    };
    const reached = deferred();
    const gate = deferred();
    const fake = fakeSdk({ complete: () => { reached.resolve(); return gate.promise; } });
    stubLoader(service, fake.sdk);
    const pending = postDraft(server, draftBody(brief));
    await awaitStage(pending, reached.promise);
    assert.equal(milliseconds, 30000);
    fire();
    const response = await settledResponse(pending);
    assert.equal(response.statusCode, 503, response.body);
    assert.deepEqual(response.json(), WRITING_FAILURE);
    assert.equal(fake.calls.complete.length, 1);
    gate.resolve({ stopReason: "stop", text: "Late text" });
    await flush();
    assert.equal(fake.calls.complete.length, 1, "late completion has no second call");
  });
});

test("AC-13 setup resolving after expiry never starts completion", async () => {
  // loadSdk resolves late.
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    let milliseconds;
    let fire;
    service.scheduleDeadline = (ms, callback) => {
      milliseconds = ms;
      fire = callback;
      return () => {};
    };
    const reached = deferred();
    const gate = deferred();
    const fake = fakeSdk();
    service.loadSdk = () => { reached.resolve(); return gate.promise; };
    const pending = postDraft(server, draftBody(brief));
    await awaitStage(pending, reached.promise);
    assert.equal(milliseconds, 30000);
    fire();
    assert.deepEqual((await settledResponse(pending)).json(), WRITING_FAILURE);
    gate.resolve(fake.sdk);
    await flush();
    assert.equal(fake.calls.providers.length, 0);
    assert.equal(fake.calls.model.length, 0);
    assert.equal(fake.calls.complete.length, 0);
  });

  // piProviders resolves late.
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    let milliseconds;
    let fire;
    service.scheduleDeadline = (ms, callback) => {
      milliseconds = ms;
      fire = callback;
      return () => {};
    };
    const reached = deferred();
    const gate = deferred();
    const fake = fakeSdk({ piProviders: () => { reached.resolve(); return gate.promise; } });
    stubLoader(service, fake.sdk);
    const pending = postDraft(server, draftBody(brief));
    await awaitStage(pending, reached.promise);
    assert.equal(milliseconds, 30000);
    fire();
    assert.deepEqual((await settledResponse(pending)).json(), WRITING_FAILURE);
    gate.resolve([{ id: brief.topicId, apiKey: CREDENTIAL_MARKER }]);
    await flush();
    assert.equal(fake.calls.client.length, 0);
    assert.equal(fake.calls.model.length, 0);
    assert.equal(fake.calls.complete.length, 0);
  });

  // model resolves late.
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    let milliseconds;
    let fire;
    service.scheduleDeadline = (ms, callback) => {
      milliseconds = ms;
      fire = callback;
      return () => {};
    };
    const reached = deferred();
    const gate = deferred();
    const fake = fakeSdk({ model: () => { reached.resolve(); return gate.promise; } });
    stubLoader(service, fake.sdk);
    const pending = postDraft(server, draftBody(brief));
    await awaitStage(pending, reached.promise);
    assert.equal(milliseconds, 30000);
    fire();
    assert.deepEqual((await settledResponse(pending)).json(), WRITING_FAILURE);
    gate.resolve(fake.resolvedModel);
    await flush();
    assert.equal(fake.calls.complete.length, 0);
  });
});

test("AC-14 captured application logs and error bodies omit prompt, completion and SDK error markers", async () => {
  const promptMarker = "synthetic-prompt-marker-9a1b";
  const completionMarker = "synthetic-completion-marker-7c2d";
  const errorMarker = "synthetic-sdk-error-marker-5e3f";
  const markers = [promptMarker, completionMarker, errorMarker, CREDENTIAL_MARKER];
  process.env.ANTHROPIC_API_KEY = CREDENTIAL_MARKER;
  try {
    await withApp(async ({ server, service, store, logger }) => {
      const brief = await seedBrief(store, {
        direction: `Explain the test ${promptMarker}`,
        sources: [{
          kind: "url",
          value: "https://example.org/test",
          text: `The sample took 3 seconds. ${promptMarker}`,
        }],
      });
      assert.ok(brief.prompt.includes(promptMarker), "fixture prompt carries the marker");
      const capture = captureDiagnostics(logger);
      try {
        new NestLogger("capture-probe").log("capture-probe-log-line");
        assert.equal(
          capture.lines.join("\n").includes("capture-probe-log-line"),
          true,
          "log capture is wired",
        );

        const successFake = fakeSdk({
          complete: async () => ({ stopReason: "stop", text: ` Draft ${completionMarker} ` }),
        });
        stubLoader(service, successFake.sdk);
        const success = await postDraft(server, draftBody(brief));
        assert.equal(success.statusCode, 200, success.body);
        assert.deepEqual(success.json(), { ret: 0, data: { text: `Draft ${completionMarker}` } });
        assert.equal(success.body.includes(promptMarker), false);
        assert.equal(success.body.includes(errorMarker), false);

        const nonStopFake = fakeSdk({
          complete: async () => ({ stopReason: "length", text: completionMarker }),
        });
        stubLoader(service, nonStopFake.sdk);
        const nonStop = await postDraft(server, draftBody(brief));
        assert.equal(nonStop.statusCode, 503, nonStop.body);
        assert.deepEqual(nonStop.json(), WRITING_FAILURE);
        for (const marker of markers) {
          assert.equal(nonStop.body.includes(marker), false, `non-stop body omits ${marker}`);
        }

        const failureFake = fakeSdk({
          complete: async () => {
            throw new Error(`${errorMarker} ${promptMarker} ${completionMarker} ${CREDENTIAL_MARKER}`);
          },
        });
        stubLoader(service, failureFake.sdk);
        const failure = await postDraft(server, draftBody(brief));
        assert.equal(failure.statusCode, 503, failure.body);
        assert.deepEqual(failure.json(), WRITING_FAILURE);
        for (const marker of markers) {
          assert.equal(failure.body.includes(marker), false, `failure body omits ${marker}`);
        }

        service.loadSdk = () => Promise.reject(
          new Error(`${errorMarker} ${promptMarker} ${completionMarker} ${CREDENTIAL_MARKER}`),
        );
        const loadFailure = await postDraft(server, draftBody(brief));
        assert.equal(loadFailure.statusCode, 503, loadFailure.body);
        assert.deepEqual(loadFailure.json(), WRITING_FAILURE);
        for (const marker of markers) {
          assert.equal(loadFailure.body.includes(marker), false, `load-failure body omits ${marker}`);
        }

        const logs = capture.lines.join("\n");
        for (const marker of markers) {
          assert.equal(logs.includes(marker), false, `captured logs omit ${marker}`);
        }
      } finally {
        capture.restore();
      }
    });
  } finally {
    if (ambientCredential === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = ambientCredential;
  }
});

test("AC-15 successful generation leaves the topic revision view and writes unchanged", async () => {
  await withApp(async ({ server, service, store }) => {
    const brief = await seedBrief(store);
    const saved = await store.saveRevision(brief.topicId, "Post", {
      snapshotId: brief.snapshotId,
      expectedHeadId: null,
      text: "Saved head",
    });
    assert.equal(saved.history.length, 1, "fixture has one saved run");
    const beforeRevisions = JSON.parse(JSON.stringify(await store.readRevisions(brief.topicId, "Post")));
    const beforeBrief = JSON.parse(JSON.stringify(await store.readBrief(brief.topicId)));
    const writes = [];
    for (const name of ["insert", "addSource", "addClaim", "setClaimStatus", "patchTopic", "freezeBrief", "saveRevision", "recordDecision"]) {
      const original = store[name];
      store[name] = (...args) => {
        writes.push([name, ...args]);
        return original.apply(store, args);
      };
    }
    const fake = fakeSdk({ complete: async () => ({ stopReason: "stop", text: " Suggested revision " }) });
    const loads = stubLoader(service, fake.sdk);
    const response = await postDraft(server, draftBody(brief));
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { ret: 0, data: { text: "Suggested revision" } });
    assert.equal(loads.length, 1);
    assert.equal(fake.calls.complete.length, 1);
    assert.deepEqual(writes, [], "generation performs no storage writes");
    assert.deepEqual(await store.readRevisions(brief.topicId, "Post"), beforeRevisions);
    assert.deepEqual(await store.readBrief(brief.topicId), beforeBrief);
  });
});
