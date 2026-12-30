// Browser scenarios for US-006: decision dialogs, captured request bodies and
// per-kind recovery in the mounted Outputs panel.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio, post, both, ok, httpError, choice, revisionId, revisionEntry,
  revisionView, inReview, approved, changesRequested, id,
} from "./outputs-browser.mjs";

const decisionsPath = (topicId, kind) =>
  `/api/topics/${topicId}/outputs/${kind}/decisions`;
const isDecision = (r) => r.method === "POST" && r.path.endsWith("/decisions");

function head(topic, kind, editorial, extra = {}) {
  return revisionEntry({ topicId: topic.id, kind, version: 2, briefVersion: 1, text: "Head text", editorial, ...extra });
}
function viewOf(topic, kind, entries) {
  return revisionView(topic.id, kind, { history: entries, choices: [choice(1), choice(2)] });
}
/** Open Outputs on topic with a decisions handler. */
async function open(t, topic, views, onDecision, topics = [topic]) {
  const h = await studio(t, {
    active: topics, views,
    intercept: async ({ route, request, url }) => {
      if (request.method() === "POST" && url.pathname.endsWith("/decisions")) {
        await onDecision?.({ route, request, url, h });
        return true;
      }
      return false;
    },
  });
  await h.waitForCollection(topics.map((x) => x.id));
  await h.openOutputs(topic.id);
  await h.outputs().locator('[data-role="saved-review"]').waitFor();
  return h;
}
const actions = (h) =>
  h.outputs().locator('[data-role="decision-actions"] button').allTextContents();
const dialog = (h) => h.page.locator('[data-role="decision-dialog"]');
const confirmBtn = (h) => h.page.locator('[data-role="decision-confirm"]');
const act = (h, name) =>
  h.outputs().locator('[data-role="decision-actions"]').getByRole("button", { name, exact: true });

function entryReply(topic, kind, editorial) {
  return ok(viewOf(topic, kind, [head(topic, kind, editorial)]), 201);
}

test("AC-1: Send to review posts exactly the captured body once", async (t) => {
  const topic = post(1, "T");
  const e = head(topic, "Post", undefined);
  const h = await open(t, topic, { [`${topic.id}:Post`]: viewOf(topic, "Post", [e]) },
    ({ route }) => route.fulfill(entryReply(topic, "Post", inReview())));
  await act(h, "Send to review").click();
  await confirmBtn(h).click();
  await dialog(h).waitFor({ state: "hidden" });
  const posts = h.requests.filter(isDecision);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, decisionsPath(topic.id, "Post"));
  assert.deepEqual(JSON.parse(posts[0].body), { revisionId: e.revision.id, status: "In review" });
  assert.deepEqual(await actions(h), ["Approve r2", "Request changes"]);
});

test("AC-2: Approve rN posts exactly the captured body", async (t) => {
  const topic = post(1, "T");
  const e = head(topic, "Post", inReview());
  const h = await open(t, topic, { [`${topic.id}:Post`]: viewOf(topic, "Post", [e]) },
    ({ route }) => route.fulfill(entryReply(topic, "Post", approved())));
  await act(h, "Approve r2").click();
  await confirmBtn(h).click();
  await dialog(h).waitFor({ state: "hidden" });
  const posts = h.requests.filter(isDecision);
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].body), { revisionId: e.revision.id, status: "Approved" });
  assert.deepEqual(await actions(h), []);
});

test("AC-3: Request changes sends the trimmed note", async (t) => {
  const topic = post(1, "T");
  const e = head(topic, "Post", inReview());
  const h = await open(t, topic, { [`${topic.id}:Post`]: viewOf(topic, "Post", [e]) },
    ({ route }) => route.fulfill(entryReply(topic, "Post", changesRequested("Fix units"))));
  await act(h, "Request changes").click();
  await h.page.locator('[data-role="decision-note"]').fill(" Fix units ");
  await confirmBtn(h).click();
  await dialog(h).waitFor({ state: "hidden" });
  const posts = h.requests.filter(isDecision);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, decisionsPath(topic.id, "Post"));
  assert.deepEqual(JSON.parse(posts[0].body), { revisionId: e.revision.id, status: "Changes requested", note: "Fix units" });
});

test("AC-4: controls at rest per state for both kinds", async (t) => {
  const topic = both(1, "T");
  const views = {
    [`${topic.id}:Post`]: viewOf(topic, "Post", [head(topic, "Post", undefined)]),
    [`${topic.id}:Video`]: viewOf(topic, "Video", [head(topic, "Video", inReview())]),
  };
  const h = await open(t, topic, views);
  assert.deepEqual(await actions(h), ["Send to review"]);
  await h.outputs().getByRole("button", { name: "Video", exact: true }).click();
  await h.outputs().locator('[data-role="saved-review"]').waitFor();
  await h.page.waitForFunction(() => document.querySelector('[data-role="saved-review"]')?.getAttribute("aria-label")?.startsWith("Video"));
  assert.deepEqual(await actions(h), ["Approve r2", "Request changes"]);
  for (const kind of ["Post", "Video"]) {
    for (const [s, ed] of [["Approved", approved()], ["Changes", changesRequested("n")]]) {
      const t2 = kind === "Post" ? post(1, "F") : both(1, "F");
      const views = { [`${t2.id}:${kind}`]: viewOf(t2, kind, [head(t2, kind, ed)]) };
      if (kind === "Video") views[`${t2.id}:Post`] = viewOf(t2, "Post", [head(t2, "Post", undefined)]);
      const h2 = await open(t, t2, views);
      if (kind === "Video") {
        await h2.outputs().getByRole("button", { name: "Video", exact: true }).click();
        await h2.page.waitForFunction(() => document.querySelector('[data-role="saved-review"]')?.getAttribute("aria-label")?.startsWith("Video"));
      }
      assert.deepEqual(await actions(h2), [], `${kind} ${s}`);
    }
  }
});

test("AC-5: flagged, historical and save-blocked expose no controls", async (t) => {
  const topic = post(1, "T");
  const flagged = head(topic, "Post", inReview(), { needsReview: true });
  const older = revisionEntry({ topicId: topic.id, kind: "Post", version: 1, briefVersion: 1, text: "Old", editorial: inReview() });
  const h = await open(t, topic, { [`${topic.id}:Post`]: viewOf(topic, "Post", [flagged, older]) });
  assert.deepEqual(await actions(h), []);
  assert.equal(await h.outputs().getByRole("button", { name: /^(Approve|Send|Request)/ }).count(), 0);

  const t2 = post(2, "B");
  const ok2 = head(t2, "Post", inReview());
  const h2 = await studio(t, {
    active: [t2], views: { [`${t2.id}:Post`]: viewOf(t2, "Post", [ok2]) },
    intercept: async ({ route, request }) => {
      if (request.method() === "POST" && request.url().endsWith("/revisions")) {
        await route.abort("failed");
        return true;
      }
      return false;
    },
  });
  await h2.waitForCollection([t2.id]);
  await h2.openOutputs(t2.id);
  await h2.outputs().locator('[data-role="saved-review"]').waitFor();
  await h2.outputs().locator('[data-role="outputs-draft"]').fill("changed");
  await h2.outputs().locator('[data-role="outputs-save"]').click();
  await h2.outputs().locator('[data-role="outputs-save-blocked"]').waitFor();
  assert.deepEqual(await actions(h2), []);
});

test("AC-6 and AC-7: dialog names the capture and Escape cancels", async (t) => {
  const topic = post(1, "T");
  const h = await open(t, topic, { [`${topic.id}:Post`]: viewOf(topic, "Post", [head(topic, "Post", inReview())]) });
  await act(h, "Approve r2").click();
  const text = await dialog(h).textContent();
  assert.match(text, new RegExp(topic.id));
  assert.match(text, /Post r2/);
  assert.match(text, /Private review/);
  await h.page.keyboard.press("Escape");
  await dialog(h).waitFor({ state: "hidden" });
  assert.equal(h.requests.filter(isDecision).length, 0);
  // Escape must not close Outputs; focus returns to the originating action.
  assert.equal(await h.outputs().isVisible(), true);
  assert.equal(await act(h, "Approve r2").evaluate((el) => el === document.activeElement), true);
});

test("AC-5: Tab stays inside the confirmation dialog", async (t) => {
  const topic = post(1, "T");
  const h = await open(t, topic, { [`${topic.id}:Post`]: viewOf(topic, "Post", [head(topic, "Post", inReview())]) });
  await act(h, "Approve r2").click();
  await confirmBtn(h).focus();
  await h.page.keyboard.press("Tab");
  const disclosure = dialog(h).locator("summary");
  assert.equal(await disclosure.evaluate(el => el === document.activeElement), true);
  await h.page.keyboard.press("Enter");
  assert.equal(await dialog(h).locator("details").evaluate(el => el.open), true);
  await h.page.keyboard.press("Shift+Tab");
  assert.equal(await confirmBtn(h).evaluate(el => el === document.activeElement), true);
  for (let i = 0; i < 4; i++) {
    await h.page.keyboard.press("Tab");
    assert.equal(await dialog(h).evaluate((el) => el.contains(document.activeElement)), true);
  }
});

test("AC-8: blank and over-500 notes block confirmation", async (t) => {
  const topic = post(1, "T");
  const h = await open(t, topic, { [`${topic.id}:Post`]: viewOf(topic, "Post", [head(topic, "Post", inReview())]) });
  await act(h, "Request changes").click();
  const note = h.page.locator('[data-role="decision-note"]');
  await note.fill("   ");
  assert.equal(await confirmBtn(h).isDisabled(), true);
  await note.fill("x".repeat(501));
  assert.equal(await confirmBtn(h).isDisabled(), true);
  await note.fill("😀".repeat(500));
  assert.equal(await confirmBtn(h).isDisabled(), false);
  assert.equal(h.requests.filter(isDecision).length, 0);
});

function gate() {
  let release;
  const p = new Promise((r) => (release = r));
  return { p, release };
}

test("AC-9 and AC-10: duplicate confirm and pending locks", async (t) => {
  const topic = both(1, "T");
  const g = gate();
  const views = {
    [`${topic.id}:Post`]: viewOf(topic, "Post", [head(topic, "Post", inReview())]),
    [`${topic.id}:Video`]: viewOf(topic, "Video", [head(topic, "Video", undefined)]),
  };
  const h = await open(t, topic, views, async ({ route }) => {
    await g.p;
    await route.fulfill(entryReply(topic, "Post", approved()));
  });
  await act(h, "Approve r2").click();
  await confirmBtn(h).dblclick().catch(() => {});
  await confirmBtn(h).click({ force: true, timeout: 500 }).catch(() => {});
  await h.page.getByText("Recording decision…").waitFor();
  assert.equal(await h.outputs().locator('[data-role="outputs-save"]').isDisabled(), true);
  assert.equal(await h.outputs().getByRole("button", { name: "Reload outputs" }).isDisabled(), true);
  assert.equal(await h.outputs().getByRole("button", { name: "Video", exact: true }).isDisabled(), true);
  assert.equal(h.requests.filter(isDecision).length, 1);
  g.release();
  await dialog(h).waitFor({ state: "hidden" });
  assert.equal(h.requests.filter(isDecision).length, 1);
});

test("AC-11: success updates history, keeps draft and selection", async (t) => {
  const topic = post(1, "T");
  const h = await open(t, topic, { [`${topic.id}:Post`]: viewOf(topic, "Post", [head(topic, "Post", inReview())]) },
    ({ route }) => route.fulfill(entryReply(topic, "Post", approved())));
  const draft = h.outputs().locator('[data-role="outputs-draft"]');
  await draft.fill("Unsaved words");
  await h.outputs().locator('[data-role="outputs-brief"]').selectOption(snapshotOf(1));
  await act(h, "Approve r2").click();
  await confirmBtn(h).click();
  await dialog(h).waitFor({ state: "hidden" });
  assert.equal(await h.outputs().locator('[data-role="review-primary"]').textContent(), "Approved");
  assert.equal(await draft.inputValue(), "Unsaved words");
  assert.equal(await h.outputs().locator('[data-role="outputs-brief"]').inputValue(), snapshotOf(1));
});
const snapshotOf = (n) => choice(n).snapshotId;

test("AC-12: late success after leaving the topic is discarded", async (t) => {
  const a = post(1, "A");
  const b = post(2, "B");
  const g = gate();
  const bEntry = revisionEntry({ topicId: b.id, kind: "Post", version: 1, briefVersion: 1, text: "B text", revision: 50 });
  const h = await open(t, a, {
    [`${a.id}:Post`]: viewOf(a, "Post", [head(a, "Post", inReview())]),
    [`${b.id}:Post`]: viewOf(b, "Post", [bEntry]),
  }, async ({ route }) => {
    await g.p;
    await route.fulfill(entryReply(a, "Post", approved())).catch(() => {});
  }, [a, b]);
  await act(h, "Approve r2").click();
  await confirmBtn(h).click();
  await h.page.getByText("Recording decision…").waitFor();
  // Navigate in-app (no reload) while the decision is still pending.
  await h.outputs().getByRole("button", { name: "Back to topic" }).dispatchEvent("click");
  await h.closeDetail();
  await h.openOutputs(b.id);
  await h.outputs().locator('[data-role="saved-review"]').waitFor();
  g.release();
  await h.page.waitForTimeout(300);
  assert.equal(await h.outputs().locator('[data-part="revision-text"]').first().textContent(), "B text");
  assert.equal(await h.outputs().locator('[data-role="review-primary"]').textContent(), "Draft");
});

test("AC-13: 409 shows stale alert and never retargets", async (t) => {
  const topic = post(1, "T");
  const h = await open(t, topic, { [`${topic.id}:Post`]: viewOf(topic, "Post", [head(topic, "Post", inReview())]) },
    ({ route }) => route.fulfill(httpError(409)));
  await act(h, "Approve r2").click();
  await confirmBtn(h).click();
  const alert = h.outputs().locator('[data-role="decision-error"]');
  await alert.waitFor();
  assert.match(await alert.textContent(), /stale/i);
  assert.deepEqual(await actions(h), []);
  assert.equal(h.requests.filter(isDecision).length, 1);
});

const bad = {
  offline: ({ route }) => route.abort("failed"),
  "500": ({ route }) => route.fulfill(httpError(500)),
  "200 not 201": ({ route }) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ret: 0, data: null }) }),
  "wrong editorial": ({ route }) => route.fulfill(entryReply({ id: id(1) }, "Post", changesRequested("x"))),
  "editorial with revisionId": ({ route }) => route.fulfill(entryReply({ id: id(1) }, "Post", { status: "In review", revisionId: "another-id" })),
  "whitespace note": ({ route }) => route.fulfill(entryReply({ id: id(1) }, "Post", changesRequested("   "))),
  "malformed json": ({ route }) => route.fulfill({ status: 201, contentType: "application/json", body: "{" }),
  "incomplete view": ({ route }) => route.fulfill(ok({ topicId: id(1), kind: "Post" }, 201)),
};

for (const [name, handler] of Object.entries(bad)) {
  test(`AC-14: ${name} keeps decisions blocked through reloads and kind switches`, async (t) => {
    const topic = both(1, "T");
    let reloadOk = false;
    const views = {
      [`${topic.id}:Post`]: viewOf(topic, "Post", [head(topic, "Post", inReview())]),
      [`${topic.id}:Video`]: viewOf(topic, "Video", [head(topic, "Video", undefined)]),
    };
    const h = await studio(t, {
      active: [topic], views,
      intercept: async (ctx) => {
        if (ctx.request.method() === "POST" && ctx.url.pathname.endsWith("/decisions")) {
          await handler(ctx);
          return true;
        }
        if (ctx.url.pathname.endsWith("/Post/revisions") && ctx.request.method() === "GET" && !reloadOk && h2Loaded) {
          await ctx.route.fulfill(ok({ topicId: topic.id, kind: "Post" }));
          return true;
        }
        return false;
      },
    });
    let h2Loaded = false;
    await h.waitForCollection([topic.id]);
    await h.openOutputs(topic.id);
    await h.outputs().locator('[data-role="saved-review"]').waitFor();
    h2Loaded = true;
    await act(h, "Approve r2").click();
    await confirmBtn(h).click();
    await h.outputs().locator('[data-role="decision-error"]').waitFor();
    // Failed manual Reload (incomplete view) keeps the block.
    await h.outputs().getByRole("button", { name: "Reload outputs" }).click();
    await h.outputs().locator('[data-role="outputs-error"]').waitFor();
    assert.deepEqual(await actions(h), []);
    // Kind switch round trip keeps the block.
    await h.outputs().getByRole("button", { name: "Video", exact: true }).click();
    await h.outputs().getByRole("button", { name: "Post", exact: true }).click();
    await h.outputs().locator('[data-role="decision-error"]').waitFor();
    assert.deepEqual(await actions(h), []);
    assert.equal(h.requests.filter(isDecision).length, 1);
  });
}

// Malformed views whose head matches the submitted Approved decision.
const malformed = {
  "NUL historical note": (view) => {
    view.history.push(head({ id: view.topicId }, "Post", changesRequested("a\0b"), { version: 1, revision: 9 }));
  },
  "unpaired surrogate historical note": (view) => {
    view.history.push(head({ id: view.topicId }, "Post", changesRequested("a\ud800b"), { version: 1, revision: 9 }));
  },
  "over-500 historical note": (view) => {
    view.history.push(head({ id: view.topicId }, "Post", changesRequested("n".repeat(501)), { version: 1, revision: 9 }));
  },
  "non-UUID choice id": (view) => {
    view.choices[0] = { ...view.choices[0], snapshotId: "not-a-uuid" };
  },
};

for (const [name, mutate] of Object.entries(malformed)) {
  test(`AC-14: ${name} in a matching 201 is rejected and manual Reload`, async (t) => {
    const topic = post(1, "T");
    const mk = () => {
      const v = viewOf(topic, "Post", [head(topic, "Post", approved())]);
      mutate(v);
      return v;
    };
    const h = await open(t, topic, { [`${topic.id}:Post`]: viewOf(topic, "Post", [head(topic, "Post", inReview())]) },
      ({ route }) => route.fulfill(ok(mk(), 201)));
    await act(h, "Approve r2").click();
    await confirmBtn(h).click();
    await h.outputs().locator('[data-role="decision-error"]').waitFor();
    h.fixture.setView(topic.id, "Post", mk());
    await h.outputs().getByRole("button", { name: "Reload outputs" }).click();
    await h.outputs().locator('[data-role="outputs-error"]').waitFor();
    assert.deepEqual(await actions(h), []);
    assert.equal(h.requests.filter(isDecision).length, 1);
  });
}

test("AC-15: manual Reload after a lost response offers only the returned head's actions", async (t) => {
  const topic = post(1, "T");
  const h = await open(t, topic, { [`${topic.id}:Post`]: viewOf(topic, "Post", [head(topic, "Post", inReview())]) },
    async ({ route, h: harness }) => {
      // The server applied the write but the response is lost.
      harness.fixture.setView(topic.id, "Post", viewOf(topic, "Post", [head(topic, "Post", approved())]));
      await route.abort("failed");
    });
  await act(h, "Approve r2").click();
  await confirmBtn(h).click();
  await h.outputs().locator('[data-role="decision-error"]').waitFor();
  assert.deepEqual(await actions(h), []);
  await h.outputs().getByRole("button", { name: "Reload outputs" }).click();
  await h.outputs().locator('[data-role="decision-error"]').waitFor({ state: "hidden" });
  assert.deepEqual(await actions(h), []);
  assert.equal(await h.outputs().locator('[data-role="review-primary"]').textContent(), "Approved");
  assert.equal(h.requests.filter(isDecision).length, 1);

  // A returned In review head offers its actions, still needing confirmation.
  const t2 = post(2, "U");
  const h2 = await open(t, t2, { [`${t2.id}:Post`]: viewOf(t2, "Post", [head(t2, "Post", inReview())]) },
    async ({ route }) => route.abort("failed"));
  await act(h2, "Approve r2").click();
  await confirmBtn(h2).click();
  await h2.outputs().locator('[data-role="decision-error"]').waitFor();
  await h2.outputs().getByRole("button", { name: "Reload outputs" }).click();
  await h2.outputs().locator('[data-role="decision-error"]').waitFor({ state: "hidden" });
  assert.deepEqual(await actions(h2), ["Approve r2", "Request changes"]);
  assert.equal(h2.requests.filter(isDecision).length, 1);
});
