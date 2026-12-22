import assert from "node:assert/strict";
import test, { after } from "node:test";
import { Logger as NestLogger } from "@nestjs/common";
import { Logger } from "@nathapp/nestjs-logging";
import { createApp } from "../dist/app-wiring.js";
import { AiService } from "../dist/modules/ai/ai.service.js";

const PAIRS = [
  { provider: "alpha", modelId: "one" },
  { provider: "beta", modelId: "two" },
];
const CONFIG = JSON.stringify(PAIRS);
const VALID = { provider: "alpha", modelId: "one", prompt: "Reply with OK" };
const SUCCESS_TUPLE = [200, { ret: 0, data: { connected: true } }];
const FAILURE_TUPLE = [503, "Connection test failed"];
const MARKERS = {
  credential: "synthetic-credential-marker-9f3a",
  exception: "synthetic-exception-marker-7c2b",
  output: "synthetic-output-marker-4e1d",
};

// The ordinary database-free suite must stay isolated from a developer's
// ambient database configuration: remove it before any application is created
// and put it back when this file is done.
const ambientDatabaseUrl = process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_DATABASE_URL;
after(() => {
  if (ambientDatabaseUrl === undefined) delete process.env.VEYRA_DATABASE_URL;
  else process.env.VEYRA_DATABASE_URL = ambientDatabaseUrl;
});

const ambientPairs = process.env.VEYRA_AI_PAIRS;
const ambientCredential = process.env.ANTHROPIC_API_KEY;
after(() => {
  if (ambientPairs === undefined) delete process.env.VEYRA_AI_PAIRS;
  else process.env.VEYRA_AI_PAIRS = ambientPairs;
  if (ambientCredential === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = ambientCredential;
});

async function withApp(run, rawPairs = CONFIG) {
  if (rawPairs === null) delete process.env.VEYRA_AI_PAIRS;
  else process.env.VEYRA_AI_PAIRS = rawPairs;
  const app = await createApp();
  try {
    await app.init();
    await run({
      app,
      server: app.getHttpAdapter().getInstance(),
      service: app.get(AiService),
      logger: app.get(Logger),
    });
  } finally {
    await app.close();
  }
}

const postTest = (server, body) =>
  server.inject({
    method: "POST",
    url: "/ai/test",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify(body),
  });

function responseTuple(res) {
  const body = res.json();
  if (res.statusCode === 200) return [res.statusCode, { ret: body.ret, data: body.data }];
  if (res.statusCode === 503) return [res.statusCode, body.message];
  return [res.statusCode, body.ret];
}

function makeFakeSdk(handlers = {}) {
  const calls = {
    piProviders: [],
    piProtocols: 0,
    createClient: [],
    model: [],
    complete: [],
  };
  const resolvedModel = handlers.resolvedModel ?? {
    provider: "alpha",
    model: "one",
    label: "resolved-model",
  };
  const client = {
    async model(provider, modelId) {
      calls.model.push([provider, modelId]);
      if (handlers.model) return handlers.model(provider, modelId);
      return resolvedModel;
    },
    async complete(model, request) {
      calls.complete.push([model, request]);
      if (handlers.complete) return handlers.complete(model, request);
      return { stopReason: "stop", text: "OK" };
    },
  };
  const sdk = {
    async piProviders(ids) {
      calls.piProviders.push(ids);
      if (handlers.piProviders) return handlers.piProviders(ids);
      return [{ id: ids[0], apiKey: MARKERS.credential }];
    },
    piProtocols() {
      calls.piProtocols += 1;
      return { protocols: "synthetic-protocols" };
    },
    createClient(options) {
      calls.createClient.push(options);
      if (handlers.createClient) return handlers.createClient(options);
      return client;
    },
  };
  return { sdk, calls, resolvedModel, client };
}

function stubLoader(service, sdkModule) {
  const loads = [];
  service.loadSdk = () => {
    loads.push([]);
    if (typeof sdkModule === "function") return sdkModule();
    return Promise.resolve(sdkModule);
  };
  return loads;
}

function manualClock() {
  const entries = [];
  let now = 0;
  return {
    entries,
    schedule(milliseconds, callback) {
      const entry = {
        at: now + milliseconds,
        delay: milliseconds,
        callback,
        cancelled: false,
        fired: false,
      };
      entries.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    advance(milliseconds) {
      const target = now + milliseconds;
      for (;;) {
        const due = entries
          .filter((entry) => !entry.cancelled && !entry.fired && entry.at <= target)
          .sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        due.fired = true;
        now = due.at;
        due.callback();
      }
      now = target;
    },
  };
}

function installClock(service, clock) {
  service.scheduleDeadline = (milliseconds, callback) =>
    clock.schedule(milliseconds, callback);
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

// Wait until a stalled request reaches its stage, or fail fast when the route
// settles without ever reaching it (for example an unimplemented endpoint).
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

test("AC-1 POST /ai/test calls options() once without arguments", async () => {
  await withApp(async ({ server, service }) => {
    const fake = makeFakeSdk();
    stubLoader(service, fake.sdk);
    const calls = [];
    const original = service.options.bind(service);
    service.options = (...args) => {
      calls.push(args);
      return original();
    };
    const res = await postTest(server, VALID);
    assert.deepEqual(responseTuple(res), SUCCESS_TUPLE);
    assert.deepEqual(calls, [[]]);
  });
});

test("AC-2 POST /ai/test rejects null, array, scalar, missing, extra and non-string bodies with 400", async () => {
  await withApp(async ({ server, service }) => {
    stubLoader(service, makeFakeSdk().sdk);
    const bodies = [
      null,
      [],
      [VALID],
      "Reply with OK",
      7,
      true,
      {},
      { modelId: "one", prompt: "Reply with OK" },
      { provider: "alpha", prompt: "Reply with OK" },
      { provider: "alpha", modelId: "one" },
      { ...VALID, extra: true },
      { ...VALID, another: 1 },
      { ...VALID, provider: 1 },
      { ...VALID, modelId: null },
      { ...VALID, prompt: 7 },
      { ...VALID, provider: ["alpha"] },
    ];
    for (const body of bodies) {
      const res = await postTest(server, body);
      assert.equal(res.statusCode, 400, `body ${JSON.stringify(body)}`);
    }
    assert.deepEqual(responseTuple(await postTest(server, VALID)), SUCCESS_TUPLE);
  });
});

test("AC-3 POST /ai/test rejects a changed prompt including a trailing space with 400", async () => {
  await withApp(async ({ server, service }) => {
    stubLoader(service, makeFakeSdk().sdk);
    for (const prompt of [
      "Reply with OK ",
      "Reply with OK\n",
      " Reply with OK",
      "reply with OK",
      "Reply with ok",
      "Reply with OK!",
      "Write",
      "",
    ]) {
      const res = await postTest(server, { ...VALID, prompt });
      assert.equal(res.statusCode, 400, `prompt ${JSON.stringify(prompt)}`);
    }
  });
});

test("AC-4 POST /ai/test rejects empty, swapped and differently cased pairs with 400", async () => {
  await withApp(async ({ server, service }) => {
    stubLoader(service, makeFakeSdk().sdk);
    for (const [provider, modelId] of [
      ["alpha", "two"],
      ["beta", "one"],
      ["Alpha", "one"],
      ["alpha", "One"],
      ["ALPHA", "ONE"],
      ["alpha", ""],
      ["", "one"],
    ]) {
      const res = await postTest(server, { provider, modelId, prompt: "Reply with OK" });
      assert.equal(res.statusCode, 400, `${provider}/${modelId}`);
    }
    const original = service.options;
    service.options = () => ({ pairs: [], prompt: "Reply with OK" });
    assert.equal((await postTest(server, VALID)).statusCode, 400);
    service.options = original;
  });
  await withApp(async ({ server, service }) => {
    stubLoader(service, makeFakeSdk().sdk);
    assert.equal((await postTest(server, VALID)).statusCode, 400);
  }, null);
});

test("AC-5 rejected POST /ai/test bodies never call the SDK loader", async () => {
  await withApp(async ({ server, service }) => {
    const fake = makeFakeSdk();
    const loads = stubLoader(service, fake.sdk);
    const rejected = [
      null,
      [],
      [VALID],
      "Reply with OK",
      7,
      true,
      {},
      { provider: "alpha", modelId: "one" },
      { ...VALID, extra: true },
      { ...VALID, provider: 1 },
      { ...VALID, prompt: "Reply with OK " },
      { ...VALID, prompt: "Write" },
      { ...VALID, modelId: "two" },
      { ...VALID, provider: "Alpha" },
    ];
    for (const body of rejected) {
      const res = await postTest(server, body);
      assert.equal(res.statusCode, 400, `body ${JSON.stringify(body)}`);
    }
    assert.deepEqual(loads, []);
    assert.equal(fake.calls.piProviders.length, 0);
    assert.equal(fake.calls.createClient.length, 0);
    assert.equal(fake.calls.model.length, 0);
    assert.equal(fake.calls.complete.length, 0);
    assert.deepEqual(responseTuple(await postTest(server, VALID)), SUCCESS_TUPLE);
    assert.equal(loads.length, 1);
  });
});

test("AC-6 POST /ai/test passes transportRetries 0 to createClient", async () => {
  await withApp(async ({ server, service }) => {
    const fake = makeFakeSdk();
    stubLoader(service, fake.sdk);
    const res = await postTest(server, VALID);
    assert.deepEqual(responseTuple(res), SUCCESS_TUPLE);
    assert.equal(fake.calls.createClient.length, 1);
    const options = fake.calls.createClient[0];
    assert.equal(Object.hasOwn(options, "transportRetries"), true);
    assert.equal(options.transportRetries, 0);
  });
});

test("AC-7 POST /ai/test calls model('alpha','one') once", async () => {
  await withApp(async ({ server, service }) => {
    const fake = makeFakeSdk();
    stubLoader(service, fake.sdk);
    const res = await postTest(server, VALID);
    assert.deepEqual(responseTuple(res), SUCCESS_TUPLE);
    assert.deepEqual(fake.calls.model, [["alpha", "one"]]);
  });
});

test("AC-8 completion success and rejection call complete once with the resolved model and fixed request", async () => {
  for (const mode of ["success", "rejection"]) {
    await withApp(async ({ server, service }) => {
      const fake = makeFakeSdk(
        mode === "rejection"
          ? { complete: async () => { throw new Error(MARKERS.exception); } }
          : {},
      );
      stubLoader(service, fake.sdk);
      const res = await postTest(server, VALID);
      assert.deepEqual(
        responseTuple(res),
        mode === "success" ? SUCCESS_TUPLE : FAILURE_TUPLE,
        mode,
      );
      assert.equal(fake.calls.complete.length, 1, mode);
      const [model, request] = fake.calls.complete[0];
      assert.equal(model, fake.resolvedModel, `${mode}: resolved model forwarded`);
      assert.deepEqual(request, { messages: [{ role: "user", content: "Reply with OK" }] });
      assert.deepEqual(Object.keys(request), ["messages"]);
      assert.deepEqual(Object.keys(request.messages[0]), ["role", "content"]);
    });
  }
});

test("AC-9 beta/two stop with padded OK returns success tuple", async () => {
  await withApp(async ({ server, service }) => {
    const fake = makeFakeSdk({
      resolvedModel: { provider: "beta", model: "two" },
      complete: async () => ({ stopReason: "stop", text: " OK " }),
    });
    stubLoader(service, fake.sdk);
    const res = await postTest(server, {
      provider: "beta",
      modelId: "two",
      prompt: "Reply with OK",
    });
    assert.deepEqual(responseTuple(res), [200, { ret: 0, data: { connected: true } }]);
    assert.deepEqual(fake.calls.model, [["beta", "two"]]);
  });
});

test("AC-10 non-stop reasons or nonmatching or blank trimmed text return error tuple", async () => {
  await withApp(async ({ server, service }) => {
    let nextResult = { stopReason: "stop", text: "OK" };
    const fake = makeFakeSdk({ complete: async () => nextResult });
    stubLoader(service, fake.sdk);
    const cases = [
      { text: "OK" },
      { stopReason: "STOP", text: "OK" },
      { stopReason: "length", text: "OK" },
      { stopReason: "tool_use", text: "OK" },
      { stopReason: "content_filter", text: "OK" },
      { stopReason: "error", text: "OK" },
      { stopReason: "stop", text: "   " },
      { stopReason: "stop", text: "" },
      { stopReason: "stop", text: "\n\t" },
      { stopReason: "stop", text: "OK!" },
      { stopReason: "stop", text: "Ok" },
      { stopReason: "stop", text: "OK\nmore" },
      { stopReason: "stop", text: "NOT OK" },
    ];
    for (const result of cases) {
      nextResult = result;
      fake.calls.complete.length = 0;
      const res = await postTest(server, VALID);
      assert.deepEqual(responseTuple(res), FAILURE_TUPLE, JSON.stringify(result));
      assert.equal(fake.calls.complete.length, 1, JSON.stringify(result));
    }
  });
});

test("AC-11 SDK setup, model resolution and completion rejections return error tuple", async () => {
  await withApp(async ({ server, service }) => {
    service.loadSdk = () => Promise.reject(new Error(MARKERS.exception));
    const res = await postTest(server, VALID);
    assert.deepEqual(responseTuple(res), FAILURE_TUPLE);
  });

  const scenarios = [
    ["piProviders rejection", { piProviders: () => { throw new Error(MARKERS.exception); } }, 0],
    ["createClient throw", { createClient: () => { throw new Error(MARKERS.exception); } }, 0],
    ["model rejection", { model: async () => { throw new Error(MARKERS.exception); } }, 0],
    ["completion rejection", { complete: async () => { throw new Error(MARKERS.exception); } }, 1],
  ];
  for (const [name, handlers, expectedComplete] of scenarios) {
    await withApp(async ({ server, service }) => {
      const fake = makeFakeSdk(handlers);
      stubLoader(service, fake.sdk);
      const res = await postTest(server, VALID);
      assert.deepEqual(responseTuple(res), FAILURE_TUPLE, name);
      assert.equal(fake.calls.complete.length, expectedComplete, name);
    });
  }
});

test("AC-12 HTTP responses across success and failure reveal no synthetic secret markers", async () => {
  process.env.ANTHROPIC_API_KEY = MARKERS.credential;
  try {
    await withApp(async ({ server, service }) => {
      let result = { stopReason: "stop", text: " OK ", responseModel: MARKERS.output };
      const fake = makeFakeSdk({
        resolvedModel: { provider: "alpha", model: "one", apiKey: MARKERS.credential },
        complete: async () => {
          if (result instanceof Error) throw result;
          return result;
        },
      });
      stubLoader(service, fake.sdk);
      const responses = [];
      result = { stopReason: "stop", text: " OK ", responseModel: MARKERS.output };
      responses.push(await postTest(server, VALID));
      result = { stopReason: "length", text: MARKERS.output };
      responses.push(await postTest(server, VALID));
      result = new Error(`${MARKERS.exception} ${MARKERS.credential} ${MARKERS.output}`);
      responses.push(await postTest(server, VALID));
      assert.deepEqual(responses.map(responseTuple), [
        SUCCESS_TUPLE,
        FAILURE_TUPLE,
        FAILURE_TUPLE,
      ]);
      for (const res of responses) {
        const surface = `${res.body}\n${JSON.stringify(res.headers)}`;
        for (const marker of Object.values(MARKERS)) {
          assert.equal(surface.includes(marker), false, `response leaked ${marker}`);
        }
      }
    });
  } finally {
    if (ambientCredential === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = ambientCredential;
  }
});

test("AC-13 captured application logs omit synthetic secret markers", async () => {
  process.env.ANTHROPIC_API_KEY = MARKERS.credential;
  try {
    await withApp(async ({ server, service, logger }) => {
      const capture = captureDiagnostics(logger);
      try {
        new NestLogger("capture-probe").log("capture-probe-no-marker");
        assert.equal(
          capture.lines.some((line) => line.includes("capture-probe-no-marker")),
          true,
          "log capture is wired",
        );
        let outcome = "success";
        const fake = makeFakeSdk({
          resolvedModel: { provider: "alpha", model: "one", apiKey: MARKERS.credential },
          complete: async () => {
            if (outcome === "exception") {
              throw new Error(`${MARKERS.exception} ${MARKERS.credential}`);
            }
            if (outcome === "output") return { stopReason: "stop", text: MARKERS.output };
            return { stopReason: "stop", text: " OK ", responseModel: MARKERS.output };
          },
        });
        stubLoader(service, fake.sdk);
        assert.deepEqual(responseTuple(await postTest(server, VALID)), SUCCESS_TUPLE);
        outcome = "output";
        assert.deepEqual(responseTuple(await postTest(server, VALID)), FAILURE_TUPLE);
        outcome = "exception";
        assert.deepEqual(responseTuple(await postTest(server, VALID)), FAILURE_TUPLE);
        const captured = capture.lines.join("\n");
        for (const marker of Object.values(MARKERS)) {
          assert.equal(captured.includes(marker), false, `logs leaked ${marker}`);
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

test("AC-14 advancing a controlled clock to 15000 ms during stalled setup, model or completion yields the error tuple", async () => {
  await withApp(async ({ server, service }) => {
    const clock = manualClock();
    installClock(service, clock);
    const loaderGate = deferred();
    const loaderStarted = deferred();
    service.loadSdk = () => {
      loaderStarted.resolve();
      return loaderGate.promise;
    };
    const pending = postTest(server, VALID);
    await awaitStage(pending, loaderStarted.promise);
    assert.equal(clock.entries.length, 1);
    assert.equal(clock.entries[0].delay, 15000);
    clock.advance(14999);
    assert.equal(clock.entries[0].fired, false);
    clock.advance(1);
    assert.equal(clock.entries[0].fired, true);
    assert.deepEqual([responseTuple(await settledResponse(pending))], [FAILURE_TUPLE]);
    const fake = makeFakeSdk();
    loaderGate.resolve(fake.sdk);
    await settle();
    assert.equal(fake.calls.complete.length, 0);
  });

  await withApp(async ({ server, service }) => {
    const clock = manualClock();
    installClock(service, clock);
    const modelGate = deferred();
    const modelStarted = deferred();
    const fake = makeFakeSdk({
      model: () => {
        modelStarted.resolve();
        return modelGate.promise;
      },
    });
    stubLoader(service, fake.sdk);
    const pending = postTest(server, VALID);
    await awaitStage(pending, modelStarted.promise);
    clock.advance(15000);
    assert.deepEqual([responseTuple(await settledResponse(pending))], [FAILURE_TUPLE]);
    modelGate.resolve(fake.resolvedModel);
    await settle();
    assert.equal(fake.calls.complete.length, 0);
  });

  await withApp(async ({ server, service }) => {
    const clock = manualClock();
    installClock(service, clock);
    const completeGate = deferred();
    const completeStarted = deferred();
    const fake = makeFakeSdk({
      complete: () => {
        completeStarted.resolve();
        return completeGate.promise;
      },
    });
    stubLoader(service, fake.sdk);
    const pending = postTest(server, VALID);
    await awaitStage(pending, completeStarted.promise);
    clock.advance(15000);
    assert.deepEqual([responseTuple(await settledResponse(pending))], [FAILURE_TUPLE]);
    completeGate.resolve({ stopReason: "stop", text: "OK" });
    await settle();
    assert.equal(fake.calls.complete.length, 1);
  });
});

test("AC-15 resuming a stalled loader or model after the deadline records zero complete calls", async () => {
  await withApp(async ({ server, service }) => {
    const clock = manualClock();
    installClock(service, clock);
    const loaderGate = deferred();
    const loaderStarted = deferred();
    service.loadSdk = () => {
      loaderStarted.resolve();
      return loaderGate.promise;
    };
    const pending = postTest(server, VALID);
    await awaitStage(pending, loaderStarted.promise);
    clock.advance(15000);
    assert.deepEqual(responseTuple(await settledResponse(pending)), FAILURE_TUPLE);
    const fake = makeFakeSdk();
    loaderGate.resolve(fake.sdk);
    await settle();
    await settle();
    assert.equal(fake.calls.complete.length, 0);
    assert.equal(fake.calls.model.length, 0);
  });

  await withApp(async ({ server, service }) => {
    const clock = manualClock();
    installClock(service, clock);
    const modelGate = deferred();
    const modelStarted = deferred();
    const fake = makeFakeSdk({
      model: () => {
        modelStarted.resolve();
        return modelGate.promise;
      },
    });
    stubLoader(service, fake.sdk);
    const pending = postTest(server, VALID);
    await awaitStage(pending, modelStarted.promise);
    clock.advance(15000);
    assert.deepEqual(responseTuple(await settledResponse(pending)), FAILURE_TUPLE);
    modelGate.resolve(fake.resolvedModel);
    await settle();
    await settle();
    assert.equal(fake.calls.complete.length, 0);
  });
});
