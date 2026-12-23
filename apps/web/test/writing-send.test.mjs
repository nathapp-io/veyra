// Browser scenarios for sending a confirmed writing preview and comparing the
// unverified suggestion with the latest saved Post. The built Next app runs on
// a free loopback port; /api/topics routes come from the outputs-browser
// fixture and the AI routes are intercepted so pending, failure and late
// settlement states stay deterministic. rewrite() is verified directly to
// avoid competing with the topic-actions suite on port 8080.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  id,
  post,
  both,
  choice,
  revisionView,
  revisionEntry,
  ok,
  httpError,
} from "./outputs-browser.mjs";
import nextConfig from "../next.config.mjs";

const PAIR = { provider: "Design", modelId: "model-1" };

const snapshot = (topicId, n, { needsReview = false } = {}) => ({
  snapshot: {
    id: choice(n).snapshotId,
    topicId,
    version: n,
    direction: "Explain the test",
    evidence: [
      {
        claimId: id(9),
        text: "Evidence.",
        kind: "url",
        value: "https://example.org/test",
      },
    ],
  },
  needsReview,
});

const suggestionBody = (text) => JSON.stringify({ ret: 0, data: { text } });
const success = (text = "Suggested post") => ({
  status: 200,
  contentType: "application/json",
  body: suggestionBody(text),
});
const failure = (status) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify({ ret: -status, data: null }),
});
const malformed = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: typeof body === "string" ? body : JSON.stringify(body),
});
const rejected = { abort: "failed" };

/** A deferred interception: the scenario decides when the route settles. */
function delayed() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fulfill(route, fixture) {
  if (fixture.abort !== undefined) {
    await route.abort(fixture.abort);
    return;
  }
  await route.fulfill({
    status: fixture.status ?? 200,
    contentType: fixture.contentType ?? "application/json",
    body:
      typeof fixture.body === "string"
        ? fixture.body
        : JSON.stringify(fixture.body),
  });
}

async function waitForRequests(list, count) {
  const deadline = Date.now() + 5000;
  while (list.length < count) {
    if (Date.now() > deadline) {
      throw Error(`expected ${count} draft request(s), saw ${list.length}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * Open one Post topic with fixture revision data and intercepted AI routes.
 * `drafts` answers each sequential POST /api/ai/draft-post; an entry may be a
 * fixture object, a promise of one, or a function receiving the request.
 */
async function openPost(
  t,
  {
    topicNo = 61,
    width = 1440,
    format = "Post",
    choices = [choice(2)],
    history = undefined,
    headText = "Saved post",
    headVersion = 2,
    briefHistory,
    pairs = [PAIR],
    briefStatus = 200,
    drafts = [success()],
    saveGate,
  } = {},
) {
  const topicId = id(topicNo);
  const topic =
    format === "Both" ? both(topicNo, "Writing") : post(topicNo, "Writing");
  const view = revisionView(topicId, "Post", {
    choices,
    history: history ?? [
      revisionEntry({
        topicId,
        kind: "Post",
        version: headVersion,
        briefVersion: headVersion,
        text: headText,
      }),
    ],
  });
  const views = { [`${topicId}:Post`]: view };
  if (format === "Both") {
    views[`${topicId}:Video`] = revisionView(topicId, "Video");
  }
  const app = await studio(t, {
    width,
    active: [topic],
    views,
    intercept: async ({ route, request, url }) => {
      if (url.pathname === `/api/topics/${topicId}/brief`) {
        if (briefStatus !== 200) await route.fulfill(httpError(briefStatus));
        else
          await route.fulfill(
            ok({
              history:
                briefHistory ??
                choices.map((item) =>
                  snapshot(topicId, Number(item.briefVersion)),
                ),
            }),
          );
        return true;
      }
      if (
        saveGate !== undefined &&
        url.pathname === `/api/topics/${topicId}/outputs/Post/revisions` &&
        request.method() === "POST"
      ) {
        await saveGate;
        return false;
      }
      return false;
    },
  });
  app.page.setDefaultTimeout(10000);
  const reads = [];
  const draftsSeen = [];
  await app.page.route("**/api/ai/options", async (route) => {
    const request = route.request();
    reads.push({
      method: request.method(),
      path: new URL(request.url()).pathname,
    });
    await route.fulfill(ok({ prompt: "Reply with OK", pairs }));
  });
  await app.page.route("**/api/ai/draft-post", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    draftsSeen.push({
      method: request.method(),
      path: url.pathname,
      contentType: request.headers()["content-type"] ?? "",
      body: request.postData() ?? "",
    });
    const index = draftsSeen.length - 1;
    let entry = drafts[Math.min(index, drafts.length - 1)];
    if (typeof entry === "function") entry = entry(request);
    await fulfill(route, await entry);
  });
  await app.waitForCollection([topicId]);
  // Wait for the initial Post revisions read to settle before handing the app
  // to a scenario: until it commits, the draft is still empty and a later
  // hydration can land in the middle of a fill and concatenate the saved head
  // with the typed text.
  const initialLoad = app.page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/api/topics/${topicId}/outputs/Post/revisions` &&
      response.request().method() === "GET",
  );
  await app.openOutputs(topicId);
  await initialLoad;
  await app.page.waitForFunction(() => {
    const region = document.querySelector('[data-role="outputs"]');
    return region !== null && !region.textContent.includes("Loading revisions…");
  });
  return { ...app, topicId, topic, draftsSeen, reads };
}

const suggestion = (app) => app.page.getByTestId("writing-suggestion");
const sendButton = (app) => app.page.getByRole("button", { name: "Send", exact: true });

async function openAssistance(app) {
  await app.page.getByRole("button", { name: "Writing assistance" }).click();
  await app.page.getByRole("combobox", { name: "Writing provider" }).waitFor();
}

async function choosePair(app, provider = PAIR.provider, model = PAIR.modelId) {
  await app.page
    .getByRole("combobox", { name: "Writing provider" })
    .selectOption(provider);
  await app.page
    .getByRole("combobox", { name: "Writing model" })
    .selectOption(model);
}

async function previewFor(app, provider, model) {
  await choosePair(app, provider, model);
  await app.page.getByRole("button", { name: "Preview request" }).click();
  await app.page.getByTestId("writing-prompt").waitFor();
}

async function waitForReloadSettled(page) {
  await page.waitForTimeout(100);
  await page.waitForFunction(() => {
    const reload = Array.from(document.querySelectorAll("button")).find(
      (node) => node.textContent?.trim() === "Reload outputs",
    );
    const refreshing = Array.from(
      document.querySelectorAll('[role="status"]'),
    ).some((node) => /Refreshing revisions/.test(node.textContent ?? ""));
    return Boolean(reload && !reload.disabled && !refreshing);
  });
}

// --- acceptance scenarios --------------------------------------------------

test("AC-1: rewrites() maps /api/ai/draft-post to the loopback API", async () => {
  const rules = await nextConfig.rewrites();
  assert.deepEqual(
    rules.find((rule) => rule.source === "/api/ai/draft-post"),
    {
      source: "/api/ai/draft-post",
      destination: "http://127.0.0.1:8080/ai/draft-post",
    },
  );
});

test("AC-2: explicit Send posts the frozen preview fields to /api/ai/draft-post", async (t) => {
  const app = await openPost(t, {
    topicNo: 61,
    pairs: [
      { provider: "Design", modelId: "model-1" },
      { provider: "Design", modelId: "model-2" },
    ],
  });
  await openAssistance(app);
  await previewFor(app, "Design", "model-2");
  const displayedPrompt = await app.page
    .getByTestId("writing-prompt")
    .textContent();
  assert.equal(app.draftsSeen.length, 0);
  await sendButton(app).click();
  await suggestion(app).waitFor();
  assert.equal(app.draftsSeen.length, 1);
  const sent = app.draftsSeen[0];
  assert.equal(sent.method, "POST");
  assert.equal(sent.path, "/api/ai/draft-post");
  assert.match(sent.contentType, /^application\/json/);
  const parsed = JSON.parse(sent.body);
  assert.deepEqual(parsed, {
    provider: "Design",
    modelId: "model-2",
    topicId: app.topicId,
    snapshotId: choice(2).snapshotId,
    prompt: displayedPrompt,
  });
  assert.deepEqual(Object.keys(parsed), [
    "provider",
    "modelId",
    "topicId",
    "snapshotId",
    "prompt",
  ]);
});

test("AC-2: colon-bearing identifiers send the exact configured pair", async (t) => {
  const app = await openPost(t, {
    topicNo: 81,
    pairs: [
      { provider: "team:alpha", modelId: "one" },
      { provider: "team", modelId: "alpha:one" },
    ],
  });
  await openAssistance(app);
  assert.equal(
    await app.page.getByRole("combobox", { name: "Writing provider" }).inputValue(),
    "",
  );
  await choosePair(app, "team:alpha", "one");
  assert.equal(
    await app.page.getByRole("combobox", { name: "Writing provider" }).inputValue(),
    "team:alpha",
  );
  assert.equal(
    await app.page.getByRole("combobox", { name: "Writing model" }).inputValue(),
    "one",
  );
  await app.page.getByRole("button", { name: "Preview request" }).click();
  await app.page.getByTestId("writing-prompt").waitFor();
  assert.match(
    await app.page.getByTestId("writing-preview").innerText(),
    /team:alpha \/ one/,
  );
  await sendButton(app).click();
  await suggestion(app).waitFor();
  const parsed = JSON.parse(app.draftsSeen[0].body);
  assert.equal(parsed.provider, "team:alpha");
  assert.equal(parsed.modelId, "one");
});

test("AC-3: repeated Send while pending issues one POST", async (t) => {
  const gate = delayed();
  const app = await openPost(t, { topicNo: 62, drafts: [gate.promise] });
  await openAssistance(app);
  await previewFor(app);
  // Both activations run in one task, before React renders the disabled Send.
  await sendButton(app).evaluate((node) => {
    node.click();
    node.click();
  });
  await waitForRequests(app.draftsSeen, 1);
  assert.equal(await sendButton(app).isDisabled(), true);
  await app.page.waitForTimeout(150);
  assert.equal(app.draftsSeen.length, 1);
  gate.resolve(success());
  await suggestion(app).waitFor();
  await app.page.waitForTimeout(100);
  assert.equal(app.draftsSeen.length, 1);
});

test("AC-4: the suggestion renders data.text literally even for HTML markup", async (t) => {
  const markup =
    '<img src=x onerror="window.__pwned=true"> <b>Suggested</b> & "quoted"\nsecond line';
  const app = await openPost(t, {
    topicNo: 63,
    drafts: [success(markup)],
  });
  await openAssistance(app);
  await previewFor(app);
  await sendButton(app).click();
  const side = app.page.locator('[data-role="writing-suggested-text"]');
  await side.waitFor();
  assert.equal(await side.textContent(), markup);
  assert.equal(
    await app.page.getByTestId("writing-suggestion").locator("img, b").count(),
    0,
  );
  assert.equal(await app.page.evaluate(() => window.__pwned), undefined);
});

test("AC-5: the suggested Post is labelled unverified", async (t) => {
  const app = await openPost(t, { topicNo: 64 });
  await openAssistance(app);
  await previewFor(app);
  await sendButton(app).click();
  await suggestion(app).waitFor();
  assert.equal(
    await app.page
      .getByTestId("writing-suggestion")
      .locator('[data-role="writing-unverified"]')
      .textContent(),
    "Unverified",
  );
  assert.match(await suggestion(app).innerText(), /unverified/i);
});

test("AC-6: comparison uses the latest saved Post even while an older revision is selected", async (t) => {
  const topicNo = 65;
  const topicId = id(topicNo);
  const history = [
    revisionEntry({
      topicId,
      kind: "Post",
      version: 3,
      briefVersion: 3,
      text: "Latest saved head",
      revision: 3,
    }),
    revisionEntry({
      topicId,
      kind: "Post",
      version: 2,
      briefVersion: 2,
      text: "Middle saved",
      revision: 2,
    }),
    revisionEntry({
      topicId,
      kind: "Post",
      version: 1,
      briefVersion: 1,
      text: "Older saved",
      revision: 1,
    }),
  ];
  const app = await openPost(t, {
    topicNo,
    choices: [choice(3), choice(2), choice(1)],
    history,
    drafts: [success()],
  });
  await app.outputs().getByRole("button", { name: "Compare r1", exact: true }).click();
  const manual = app.outputs().locator('[data-role="post-comparison"]');
  await manual.waitFor();
  assert.match(await manual.innerText(), /Older saved/);
  await openAssistance(app);
  await previewFor(app);
  await sendButton(app).click();
  await suggestion(app).waitFor();
  const savedSide = app.page.locator('[data-role="writing-saved-side"]');
  assert.equal(
    await savedSide.locator('[data-role="writing-saved-text"]').textContent(),
    "Latest saved head",
  );
  assert.match(await savedSide.innerText(), /r3/);
  assert.doesNotMatch(await savedSide.innerText(), /Older saved/);
});

test("AC-7: empty revision history shows a first-draft state", async (t) => {
  const app = await openPost(t, {
    topicNo: 66,
    history: [],
    choices: [choice(2)],
    drafts: [success()],
  });
  await openAssistance(app);
  await previewFor(app);
  await sendButton(app).click();
  await suggestion(app).waitFor();
  const savedSide = app.page.locator('[data-role="writing-saved-side"]');
  assert.match(await savedSide.innerText(), /first draft/i);
  assert.equal(
    await savedSide.locator('[data-role="writing-first-draft"]').count(),
    1,
  );
  assert.equal(
    await savedSide.locator('[data-role="writing-saved-text"]').count(),
    0,
  );
  assert.doesNotMatch(await savedSide.innerText(), /\br\d+\b/);
});

test("AC-8: a suggestion preserves the editor value including typing during the request", async (t) => {
  const gate = delayed();
  const app = await openPost(t, { topicNo: 67, drafts: [gate.promise] });
  const draft = app.outputs().locator('[data-role="outputs-draft"]');
  await draft.fill("Human draft before");
  await openAssistance(app);
  await previewFor(app);
  await sendButton(app).click();
  await waitForRequests(app.draftsSeen, 1);
  assert.equal(await draft.isEnabled(), true);
  await draft.fill("Human text typed while waiting");
  gate.resolve(success());
  await suggestion(app).waitFor();
  assert.equal(await draft.inputValue(), "Human text typed while waiting");
  assert.ok(!app.draftsSeen[0].body.includes("Human text typed while waiting"));
  assert.ok(!app.draftsSeen[0].body.includes("Human draft before"));
});

for (const [label, fixture] of [
  ["HTTP 409", failure(409)],
  ["HTTP 503", failure(503)],
  ["a network rejection", rejected],
  ["unreadable JSON", malformed("{not json")],
  ["a nonzero ret", malformed({ ret: 1, data: { text: "Suggested post" } })],
  ["missing text", malformed({ ret: 0, data: {} })],
  ["non-string text", malformed({ ret: 0, data: { text: 42 } })],
]) {
  test(`AC-9: ${label} leaves the draft unchanged and exposes a recoverable error`, async (t) => {
    const app = await openPost(t, { topicNo: 68, drafts: [fixture] });
    const draft = app.outputs().locator('[data-role="outputs-draft"]');
    await draft.fill("Human draft stays");
    await openAssistance(app);
    await previewFor(app);
    await sendButton(app).click();
    const error = app.page.locator('[data-role="writing-error"]');
    await error.waitFor();
    assert.match(await error.textContent(), /preview/i);
    assert.equal(app.draftsSeen.length, 1);
    assert.equal(await draft.inputValue(), "Human draft stays");
    assert.equal(await app.page.getByTestId("writing-preview").count(), 0);
    assert.equal(await suggestion(app).count(), 0);
  });
}

for (const [label, text] of [
  ["blank text", "   "],
  ["empty text", ""],
  ["NUL-bearing text", "Draft\u0000text"],
  ["ill-formed Unicode", "\ud800"],
  ["text over 4000 code points", "x".repeat(4001)],
  ["padded text over 4000 code points", `${"x".repeat(4000)} `],
]) {
  test(`AC-10: ${label} never becomes an actionable suggestion`, async (t) => {
    const app = await openPost(t, { topicNo: 69, drafts: [success(text)] });
    const draft = app.outputs().locator('[data-role="outputs-draft"]');
    await draft.fill("Human draft stays");
    await openAssistance(app);
    await previewFor(app);
    await sendButton(app).click();
    await app.page.locator('[data-role="writing-error"]').waitFor();
    await app.page.waitForTimeout(100);
    assert.equal(await suggestion(app).count(), 0);
    assert.equal(
      await app.page.getByTestId("writing-comparison").count(),
      0,
    );
    assert.equal(await app.page.getByTestId("writing-preview").count(), 0);
    assert.equal(await draft.inputValue(), "Human draft stays");
    assert.equal(app.draftsSeen.length, 1);
  });
}

test("AC-11: after a failed Send a fresh preview is required before another request", async (t) => {
  const app = await openPost(t, {
    topicNo: 70,
    pairs: [
      { provider: "Design", modelId: "model-1" },
      { provider: "Design", modelId: "model-2" },
    ],
    drafts: [failure(503), success("Second suggestion")],
  });
  await openAssistance(app);
  await previewFor(app, "Design", "model-1");
  await sendButton(app).click();
  await app.page.locator('[data-role="writing-error"]').waitFor();
  assert.equal(await sendButton(app).count(), 0);
  await choosePair(app, "Design", "model-2");
  await app.page.waitForTimeout(150);
  assert.equal(await sendButton(app).count(), 0);
  assert.equal(app.draftsSeen.length, 1);
  await app.page.getByRole("button", { name: "Preview request" }).click();
  await app.page.getByTestId("writing-prompt").waitFor();
  await sendButton(app).click();
  await suggestion(app).waitFor();
  assert.equal(app.draftsSeen.length, 2);
  assert.equal(JSON.parse(app.draftsSeen[1].body).modelId, "model-2");
});

for (const [label, settlement] of [
  ["a late success", success("Late suggestion")],
  ["a late failure", failure(503)],
]) {
  test(`AC-12: closing the panel while pending ignores ${label} on reopen`, async (t) => {
    const gate = delayed();
    const app = await openPost(t, { topicNo: 71, drafts: [gate.promise] });
    await openAssistance(app);
    await previewFor(app);
    await sendButton(app).click();
    await waitForRequests(app.draftsSeen, 1);
    await app.page.getByRole("button", { name: "Dismiss" }).click();
    assert.equal(await app.page.getByTestId("writing-preview").count(), 0);
    await openAssistance(app);
    gate.resolve(settlement);
    await app.page.waitForTimeout(250);
    assert.equal(await suggestion(app).count(), 0);
    assert.equal(
      await app.page.locator('[data-role="writing-error"]').count(),
      0,
    );
    assert.equal(await app.page.getByText("Late suggestion").count(), 0);
    assert.equal(
      await app.page.getByRole("combobox", { name: "Writing provider" }).inputValue(),
      "",
    );
  });
}

test("AC-13: a suggestion from a previous snapshot is not visible after switching, including delayed responses", async (t) => {
  const gate = delayed();
  const app = await openPost(t, {
    topicNo: 72,
    choices: [choice(3), choice(2)],
    headVersion: 3,
    drafts: [success("First snapshot suggestion"), gate.promise],
  });
  await openAssistance(app);
  await previewFor(app);
  await sendButton(app).click();
  await suggestion(app).waitFor();
  assert.equal(await app.page.getByText("First snapshot suggestion").count(), 1);
  const briefSelect = app.page.locator('[data-role="outputs-brief"]');
  await briefSelect.selectOption(choice(2).snapshotId);
  await suggestion(app).waitFor({ state: "detached" });
  await app.page.getByRole("button", { name: "Preview request" }).click();
  await app.page.getByTestId("writing-prompt").waitFor();
  await sendButton(app).click();
  await waitForRequests(app.draftsSeen, 2);
  await briefSelect.selectOption(choice(3).snapshotId);
  await app.page.getByTestId("writing-preview").waitFor({ state: "detached" });
  gate.resolve(success("Delayed snapshot suggestion"));
  await app.page.waitForTimeout(250);
  assert.equal(await suggestion(app).count(), 0);
  assert.equal(await app.page.getByText("Delayed snapshot suggestion").count(), 0);
  assert.equal(app.draftsSeen.length, 2);
});

test("AC-13: a suggestion from a previous pair is not visible after switching, including delayed responses", async (t) => {
  const gate = delayed();
  const app = await openPost(t, {
    topicNo: 73,
    pairs: [
      { provider: "Design", modelId: "model-1" },
      { provider: "Design", modelId: "model-2" },
    ],
    drafts: [success("First pair suggestion"), gate.promise],
  });
  await openAssistance(app);
  await previewFor(app, "Design", "model-1");
  await sendButton(app).click();
  await suggestion(app).waitFor();
  assert.equal(await app.page.getByText("First pair suggestion").count(), 1);
  await choosePair(app, "Design", "model-2");
  await suggestion(app).waitFor({ state: "detached" });
  await app.page.getByRole("button", { name: "Preview request" }).click();
  await app.page.getByTestId("writing-prompt").waitFor();
  await sendButton(app).click();
  await waitForRequests(app.draftsSeen, 2);
  await choosePair(app, "Design", "model-1");
  await app.page.getByTestId("writing-preview").waitFor({ state: "detached" });
  gate.resolve(success("Delayed pair suggestion"));
  await app.page.waitForTimeout(250);
  assert.equal(await suggestion(app).count(), 0);
  assert.equal(await app.page.getByText("Delayed pair suggestion").count(), 0);
  assert.equal(
    await app.page.locator('[data-role="writing-error"]').count(),
    0,
  );
  assert.equal(app.draftsSeen.length, 2);
});

test("AC-13: no suggestion from a previous output kind is visible after switching, including delayed responses", async (t) => {
  const gate = delayed();
  const app = await openPost(t, {
    topicNo: 74,
    format: "Both",
    drafts: [success("Post kind suggestion"), gate.promise],
  });
  const videoKind = app.outputs().getByRole("button", { name: "Video", exact: true });
  const postKind = app.outputs().getByRole("button", { name: "Post", exact: true });
  await openAssistance(app);
  await previewFor(app);
  await sendButton(app).click();
  await suggestion(app).waitFor();
  assert.equal(await app.page.getByText("Post kind suggestion").count(), 1);
  await videoKind.click();
  assert.equal(await suggestion(app).count(), 0);
  await postKind.click();
  await openAssistance(app);
  assert.equal(await suggestion(app).count(), 0);
  assert.equal(await app.page.getByText("Post kind suggestion").count(), 0);
  await previewFor(app);
  await sendButton(app).click();
  await waitForRequests(app.draftsSeen, 2);
  await videoKind.click();
  await postKind.click();
  gate.resolve(success("Delayed kind suggestion"));
  await app.page.waitForTimeout(250);
  await openAssistance(app);
  assert.equal(await suggestion(app).count(), 0);
  assert.equal(await app.page.getByText("Delayed kind suggestion").count(), 0);
  assert.equal(
    await app.page.locator('[data-role="writing-error"]').count(),
    0,
  );
  assert.equal(app.draftsSeen.length, 2);
});

test("AC-13: no suggestion from a previous topic is visible after switching, including delayed responses", async (t) => {
  const gate = delayed();
  const topicA = id(75);
  const topicB = id(76);
  const viewFor = (topicId) =>
    revisionView(topicId, "Post", {
      choices: [choice(2)],
      history: [
        revisionEntry({
          topicId,
          kind: "Post",
          version: 2,
          briefVersion: 2,
          text: `Saved ${topicId}`,
        }),
      ],
    });
  const app = await studio(t, {
    active: [post(75, "First topic"), post(76, "Second topic")],
    views: {
      [`${topicA}:Post`]: viewFor(topicA),
      [`${topicB}:Post`]: viewFor(topicB),
    },
    intercept: async ({ route, url }) => {
      const match = url.pathname.match(/^\/api\/topics\/([^/]+)\/brief$/);
      if (match) {
        const topicId = decodeURIComponent(match[1]);
        await route.fulfill(ok({ history: [snapshot(topicId, 2)] }));
        return true;
      }
      return false;
    },
  });
  app.page.setDefaultTimeout(10000);
  const draftsSeen = [];
  await app.page.route("**/api/ai/options", (route) =>
    route.fulfill(ok({ prompt: "Reply with OK", pairs: [PAIR] })),
  );
  await app.page.route("**/api/ai/draft-post", async (route) => {
    draftsSeen.push({
      method: route.request().method(),
      body: route.request().postData() ?? "",
    });
    const index = draftsSeen.length - 1;
    const fixture = index === 0 ? success("Topic A suggestion") : await gate.promise;
    await fulfill(route, fixture);
  });
  await app.waitForCollection([topicA, topicB]);
  await app.openOutputs(topicA);
  await openAssistance(app);
  await previewFor(app);
  await sendButton(app).click();
  await suggestion(app).waitFor();
  assert.equal(await app.page.getByText("Topic A suggestion").count(), 1);
  await app.closeDetail();
  await app.openOutputs(topicB);
  await openAssistance(app);
  assert.equal(await suggestion(app).count(), 0);
  assert.equal(await app.page.getByText("Topic A suggestion").count(), 0);
  await previewFor(app);
  await sendButton(app).click();
  await waitForRequests(draftsSeen, 2);
  await app.closeDetail();
  await app.openOutputs(topicA);
  await openAssistance(app);
  gate.resolve(success("Delayed topic suggestion"));
  await app.page.waitForTimeout(250);
  assert.equal(await suggestion(app).count(), 0);
  assert.equal(await app.page.getByText("Delayed topic suggestion").count(), 0);
  assert.equal(
    await app.page.locator('[data-role="writing-error"]').count(),
    0,
  );
  assert.equal(draftsSeen.length, 2);
});

test("AC-14: a suggestion does not survive reloading revisions even when the head is unchanged", async (t) => {
  const app = await openPost(t, {
    topicNo: 77,
    drafts: [success("Pre-refresh suggestion")],
  });
  await openAssistance(app);
  await previewFor(app);
  await sendButton(app).click();
  await suggestion(app).waitFor();
  const reload = app
    .outputs()
    .getByRole("button", { name: "Reload outputs", exact: true });
  const refreshed = app.page.waitForResponse(
    (response) =>
      response.url().includes(`/api/topics/${app.topicId}/outputs/Post/revisions`) &&
      response.request().method() === "GET",
  );
  await reload.click();
  await refreshed;
  await suggestion(app).waitFor({ state: "detached" });
  await waitForReloadSettled(app.page);
  assert.equal(await suggestion(app).count(), 0);
  assert.equal(await app.page.getByText("Pre-refresh suggestion").count(), 0);
  assert.equal(app.draftsSeen.length, 1);
  assert.equal(
    await app
      .outputs()
      .locator('[data-part="revision-text"]')
      .first()
      .textContent(),
    "Saved post",
  );
});

test("AC-14: a delayed suggestion from before a refresh never appears", async (t) => {
  const gate = delayed();
  const app = await openPost(t, { topicNo: 78, drafts: [gate.promise] });
  await openAssistance(app);
  await previewFor(app);
  await sendButton(app).click();
  await waitForRequests(app.draftsSeen, 1);
  const reload = app
    .outputs()
    .getByRole("button", { name: "Reload outputs", exact: true });
  const refreshed = app.page.waitForResponse(
    (response) =>
      response.url().includes(`/api/topics/${app.topicId}/outputs/Post/revisions`) &&
      response.request().method() === "GET",
  );
  await reload.click();
  await refreshed;
  await waitForReloadSettled(app.page);
  gate.resolve(success("Delayed pre-refresh suggestion"));
  await app.page.waitForTimeout(250);
  assert.equal(await suggestion(app).count(), 0);
  assert.equal(await app.page.getByText("Delayed pre-refresh suggestion").count(), 0);
  assert.equal(
    await app.page.locator('[data-role="writing-error"]').count(),
    0,
  );
  assert.equal(app.draftsSeen.length, 1);
});

// --- lifecycle -------------------------------------------------------------

test("Save initiation blocks assistance and clears a displayed suggestion", async (t) => {
  const saveGate = delayed();
  const app = await openPost(t, {
    topicNo: 79,
    drafts: [success("Pre-save suggestion")],
    saveGate: saveGate.promise,
  });
  const draft = app.outputs().locator('[data-role="outputs-draft"]');
  await draft.fill("Human revision");
  await openAssistance(app);
  await previewFor(app);
  await sendButton(app).click();
  await suggestion(app).waitFor();
  await app
    .outputs()
    .getByRole("button", { name: "Save revision", exact: true })
    .click();
  await suggestion(app).waitFor({ state: "detached" });
  assert.equal(
    await app.page.getByRole("combobox", { name: "Writing provider" }).isDisabled(),
    true,
  );
  saveGate.resolve();
  await app.outputs().locator('[data-role="outputs-history"] [data-version="3"]').waitFor();
});

test("Save initiation invalidates a pending send", async (t) => {
  const sendGate = delayed();
  const app = await openPost(t, { topicNo: 80, drafts: [sendGate.promise] });
  const draft = app.outputs().locator('[data-role="outputs-draft"]');
  await draft.fill("Human revision during send");
  await openAssistance(app);
  await previewFor(app);
  await sendButton(app).click();
  await waitForRequests(app.draftsSeen, 1);
  await app
    .outputs()
    .getByRole("button", { name: "Save revision", exact: true })
    .click();
  await app.outputs().locator('[data-role="outputs-history"] [data-version="3"]').waitFor();
  sendGate.resolve(success("Late pre-save suggestion"));
  await app.page.waitForTimeout(250);
  assert.equal(await suggestion(app).count(), 0);
  assert.equal(await app.page.getByText("Late pre-save suggestion").count(), 0);
  assert.equal(
    await app.page.locator('[data-role="writing-error"]').count(),
    0,
  );
});
