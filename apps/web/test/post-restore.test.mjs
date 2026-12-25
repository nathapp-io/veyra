import test from "node:test";
import assert from "node:assert/strict";
import { studio, post, choice, revisionEntry, revisionView, snapshotId, revisionId, ok, httpError, settled } from "./outputs-browser.mjs";

const endpoint = (id) => `/api/topics/${id}/outputs/Post/revisions`;
function fixture(topic, headText = "Current", { choices = [choice(2), choice(1)], flagged = true } = {}) {
  return revisionView(topic.id, "Post", { choices, history: [
    revisionEntry({ topicId: topic.id, kind: "Post", version: 3, briefVersion: 2, text: headText, revision: 103, snapshot: 2 }),
    revisionEntry({ topicId: topic.id, kind: "Post", version: 2, briefVersion: 2, text: "Middle", revision: 102, snapshot: 2 }),
    revisionEntry({ topicId: topic.id, kind: "Post", version: 1, briefVersion: 1, text: "Earlier copy", revision: 101, snapshot: 1, needsReview: flagged }),
  ] });
}
async function open(t, options = {}) {
  const topic = post(31, "Restore topic");
  const view = fixture(topic, options.headText, { choices: options.choices, flagged: true });
  const ui = await studio(t, { active: [topic], views: { [`${topic.id}:Post`]: view }, intercept: options.intercept });
  await ui.waitForCollection([topic.id]); await ui.openOutputs(topic.id);
  await ui.outputs().getByRole("button", { name: "Compare r1", exact: true }).waitFor();
  await ui.outputs().getByRole("button", { name: "Compare r1", exact: true }).click();
  return { ...ui, topic, view, root: ui.outputs() };
}
const restore = (root) => root.getByRole("button", { name: "Restore as new draft", exact: true });
const save = (root) => root.getByRole("button", { name: "Save revision", exact: true });
const draft = (root) => root.locator('[data-role="outputs-draft"]');
const dialogs = (page, accept) => { const seen = []; page.on("dialog", d => { seen.push(d.message()); accept ? void d.accept() : void d.dismiss(); }); return seen; };

test("AC-1, AC-2, AC-3: restore replaces only after confirmation; declined text survives and clean staging asks nothing", async t => {
  const { page, root } = await open(t); const prompts = dialogs(page, true); const area = draft(root);
  await area.fill("unsaved Markdown"); await restore(root).click();
  assert.deepEqual(prompts, ["Discard the unsaved text?"]); assert.equal(await area.inputValue(), "Earlier copy");
  prompts.length = 0; await area.fill("keep this"); page.removeAllListeners("dialog"); const declined = dialogs(page, false);
  await restore(root).click(); assert.deepEqual(declined, ["Discard the unsaved text?"]); assert.equal(await area.inputValue(), "keep this");
  const clean = await open(t); const cleanPrompts = dialogs(clean.page, false);
  await restore(clean.root).click(); assert.deepEqual(cleanPrompts, []); assert.equal(await draft(clean.root).inputValue(), "Earlier copy");
});

test("AC-4, AC-5, AC-6: staging sends no POST and becomes dirty; no eligible selection disables restore", async t => {
  const { page, root, requests } = await open(t); const prompt = dialogs(page, false);
  await restore(root).click(); assert.equal(requests.filter(r => r.method === "POST").length, 0);
  await root.getByRole("button", { name: "Back to topic", exact: true }).click(); assert.deepEqual(prompt, ["Discard the unsaved text?"]);
  const noChoice = await open(t, { choices: [] });
  assert.equal(await restore(noChoice.root).isDisabled(), true);
});

test("AC-7, AC-8: restore is disabled during Post reload and save", async t => {
  let release; const gate = new Promise(resolve => { release = resolve; }); let delay = false;
  const ui = await open(t, { intercept: async ({ route, request, url, fixture: data }) => {
    if (delay && request.method() === "GET" && url.pathname === endpoint(ui.topic.id)) { await gate; await route.fulfill(ok(data.view(ui.topic.id, "Post"))); return true; }
    if (request.method() === "POST" && url.pathname === endpoint(ui.topic.id)) { await gate; const result = data.save(ui.topic.id, "Post", JSON.parse(request.postData())); await route.fulfill(ok(result.view, 201)); return true; }
    return false;
  }});
  try {
    delay = true; const reload = ui.root.getByRole("button", { name: "Reload outputs", exact: true }).click();
    await ui.root.getByText("Refreshing revisions…").waitFor(); assert.equal(await restore(ui.root).isDisabled(), true); release(); await reload;
  } finally { release(); }
  // A separate pending-save test below also verifies the synchronous duplicate guard.
  const pending = Promise.withResolvers();
  const second = await open(t, { intercept: async ({ route, request, url }) => {
    if (request.method() === "POST" && url.pathname === endpoint(second.topic.id)) { await pending.promise; await route.fulfill(httpError(409)); return true; }
    return false;
  }});
  await restore(second.root).click(); const posted = second.page.waitForRequest(r => r.method() === "POST"); await save(second.root).click(); await posted;
  assert.equal(await restore(second.root).isDisabled(), true);
  await second.page.evaluate(() => document.querySelector('[data-role="outputs-save"]')?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await second.page.waitForTimeout(100);
  assert.equal(second.requests.filter(r => r.method === "POST").length, 1);
  pending.resolve();
});

test("AC-9 through AC-15: save restored text against current head, guard duplicates, apply returned history and recover 409", async t => {
  let attempt = 0;
  const ui = await open(t, { intercept: async ({ route, request, url, fixture: data }) => {
    if (request.method() !== "POST" || url.pathname !== endpoint(ui.topic.id)) return false;
    attempt++; const payload = JSON.parse(request.postData());
    if (attempt === 1) {
      const head = revisionEntry({ topicId: ui.topic.id, kind: "Post", version: 4, briefVersion: 2, text: "New head", revision: 104, snapshot: 2 });
      data.setView(ui.topic.id, "Post", { ...data.view(ui.topic.id, "Post"), history: [head, ...data.view(ui.topic.id, "Post").history] });
      await route.fulfill(httpError(409)); return true;
    }
    assert.deepEqual(payload, { snapshotId: snapshotId(2), expectedHeadId: revisionId(104), text: "Edited" });
    const result = data.save(ui.topic.id, "Post", payload); await route.fulfill(ok(result.view, 201)); return true;
  }});
  await restore(ui.root).click(); assert.deepEqual(JSON.parse(ui.requests.find(r => r.method === "POST")?.body ?? "{}"), {});
  assert.equal(await ui.root.locator('[data-role="outputs-draft"]').inputValue(), "Earlier copy");
  // First save demonstrates the exact staged text and conflict retention.
  const firstPost = ui.page.waitForRequest(r => r.method() === "POST"); await save(ui.root).click(); const first = await firstPost;
  assert.deepEqual(JSON.parse(first.postData()), { snapshotId: snapshotId(2), expectedHeadId: revisionId(103), text: "Earlier copy" });
  await ui.root.locator('[data-role="outputs-save-error"]').waitFor(); assert.equal(await draft(ui.root).inputValue(), "Earlier copy"); assert.equal(await save(ui.root).isDisabled(), true);
  const reload = ui.page.waitForResponse(r => r.request().method() === "GET" && new URL(r.url()).pathname === endpoint(ui.topic.id)); await ui.root.locator('[data-role="outputs-save-error"] button').click(); await reload;
  await draft(ui.root).fill("Edited"); const final = ui.page.waitForResponse(r => r.request().method() === "POST"); await save(ui.root).click(); await final;
  await ui.root.locator('[data-role="outputs-history"] h4', { hasText: "r5 · Brief 2" }).waitFor();
  assert.equal(attempt, 2); assert.deepEqual(await ui.root.locator('[data-role="outputs-history"] h4').allTextContents(), ["r5 · Brief 2", "r4 · Brief 2", "r3 · Brief 2", "r2 · Brief 2", "r1 · Brief 1"]);
});

test("AC-11: HTTP 201 history is rendered in returned order with original text", async t => {
  const ui = await open(t);
  await restore(ui.root).click();
  await ui.root.locator('[data-role="outputs-draft"]').fill("Restored copy");
  const saved = ui.page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === endpoint(ui.topic.id));
  await save(ui.root).click();
  assert.equal((await saved).status(), 201);
  await settled(ui.page);
  await ui.root.locator('[data-role="outputs-history"] [data-part="revision-text"]').first().waitFor();
  assert.deepEqual(await ui.root.locator('[data-role="outputs-history"] [data-part="revision-text"]').allTextContents(), ["Restored copy", "Current", "Middle", "Earlier copy"]);
});

test("AC-12: unchanged current text with same snapshot is not posted", async t => {
  const ui = await open(t, { headText: "Earlier copy" });
  await restore(ui.root).click();
  assert.equal(await draft(ui.root).inputValue(), "Earlier copy");
  assert.equal(await save(ui.root).isDisabled(), false);
  await save(ui.root).click(); await ui.page.waitForTimeout(100);
  assert.equal(ui.requests.filter(r => r.method === "POST").length, 0);
});
