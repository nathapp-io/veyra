import test from "node:test";
import assert from "node:assert/strict";
import { studio, post, choice, revisionEntry, revisionView, snapshotId, revisionId, ok, httpError } from "./outputs-browser.mjs";

const endpoint = id => `/api/topics/${id}/outputs/Post/revisions`;
const writing = async ({ route, request, url }) => {
  if (url.pathname === "/api/ai/options") { await route.fulfill(ok({ prompt: "Reply with OK", pairs: [{ provider: "fake", modelId: "model" }] })); return true; }
  if (url.pathname.endsWith("/brief")) { await route.fulfill(ok({ history: [{ snapshot: { id: snapshotId(1), topicId: url.pathname.split("/")[3], direction: "A post", evidence: [] }, needsReview: false }] })); return true; }
  if (url.pathname === "/api/ai/draft-post" && request.method() === "POST") { await route.fulfill(ok({ text: "Suggested copy" })); return true; }
  return false;
};
async function open(t, { empty = false, intercept = writing, waitSuggestion = true } = {}) {
  const topic = post(71, "Writing");
  const view = revisionView(topic.id, "Post", { choices: [choice(1)], history: empty ? [] : [revisionEntry({ topicId: topic.id, kind: "Post", version: 2, briefVersion: 1, text: "Saved copy", revision: 72, snapshot: 1 })] });
  const ui = await studio(t, { active: [topic], views: { [`${topic.id}:Post`]: view }, intercept });
  await ui.waitForCollection([topic.id]); await ui.openOutputs(topic.id);
  const root = ui.outputs();
  await root.getByRole("button", { name: "Writing assistance" }).click();
  await root.getByLabel("Writing provider").selectOption("fake");
  await root.getByLabel("Writing model").selectOption("model");
  await root.getByRole("button", { name: "Preview request" }).click();
  await root.getByRole("button", { name: "Send", exact: true }).click();
  if (waitSuggestion) await root.getByTestId("writing-suggestion").waitFor();
  return { ...ui, topic, root, area: root.locator('[data-role="outputs-draft"]') };
}
const accept = root => root.getByRole("button", { name: "Accept", exact: true });
const discard = root => root.getByRole("button", { name: "Discard", exact: true });
const topicPosts = ui => ui.requests.filter(r => r.method === "POST");
const savedPayload = (expectedHeadId = revisionId(72)) => ({
  snapshotId: snapshotId(1), expectedHeadId, text: "Suggested copy",
});
function assertSingleSave(ui, expectedHeadId = revisionId(72)) {
  assert.deepEqual(topicPosts(ui).map(r => ({ path: r.path, body: JSON.parse(r.body) })), [
    { path: endpoint(ui.topic.id), body: savedPayload(expectedHeadId) },
  ]);
}
async function saveRevision(ui) {
  const response = ui.page.waitForResponse(r =>
    r.request().method() === "POST" && new URL(r.url()).pathname === endpoint(ui.topic.id));
  await Promise.all([response, ui.root.getByRole("button", { name: "Save revision" }).click()]);
  await ui.root.getByText("Saving revision…", { exact: true }).waitFor({ state: "hidden" });
}

test("AC-1: Discard preserves editor value", async t => { const ui = await open(t); await ui.area.fill("Human text"); await discard(ui.root).click(); assert.equal(await ui.area.inputValue(), "Human text"); assert.equal(ui.requests.filter(r => r.method === "POST").length, 0); });
test("AC-2: Discard closes comparison", async t => { const ui = await open(t); await discard(ui.root).click(); assert.equal(await ui.root.getByTestId("writing-suggestion").count(), 0); });
test("AC-3: clean Accept fills editor", async t => { const ui = await open(t); await accept(ui.root).click(); assert.equal(await ui.area.inputValue(), "Suggested copy"); });
test("AC-4: dirty Accept asks before replacement", async t => { const ui = await open(t); await ui.area.fill("Human text"); let message; ui.page.once("dialog", async d => { message = d.message(); await d.dismiss(); }); await accept(ui.root).click(); assert.equal(message, "Replace the unsaved text?"); });
test("AC-5: cancelling replacement keeps latest typed text", async t => { const ui = await open(t); await ui.area.fill("Latest human text"); ui.page.once("dialog", d => void d.dismiss()); await accept(ui.root).click(); assert.equal(await ui.area.inputValue(), "Latest human text"); });
test("AC-6: cancelling replacement leaves Accept available", async t => { const ui = await open(t); await ui.area.fill("Human text"); ui.page.once("dialog", d => void d.dismiss()); await accept(ui.root).click(); assert.equal(await accept(ui.root).isVisible(), true); });
test("AC-7: confirmed replacement uses current dirty editor", async t => { let release; const gate = new Promise(resolve => { release = resolve; }); const intercept = async context => { if (context.url.pathname === "/api/ai/draft-post" && context.request.method() === "POST") { await gate; await context.route.fulfill(ok({ text: "Suggested copy" })); return true; } return writing(context); }; const ui = await open(t, { intercept, waitSuggestion: false }); await ui.root.locator('[data-role="writing-sending"]').waitFor(); await ui.area.fill("Typed while generation pending"); release(); await ui.root.getByTestId("writing-suggestion").waitFor(); let prompt; ui.page.once("dialog", async d => { prompt = d.message(); await d.dismiss(); }); await accept(ui.root).click(); assert.equal(prompt, "Replace the unsaved text?"); assert.equal(await ui.area.inputValue(), "Typed while generation pending"); assert.equal(await accept(ui.root).isVisible(), true); ui.page.once("dialog", d => void d.accept()); await accept(ui.root).click(); assert.equal(await ui.area.inputValue(), "Suggested copy"); });
test("AC-8: successful Accept closes comparison", async t => { const ui = await open(t); await accept(ui.root).click(); assert.equal(await ui.root.getByTestId("writing-suggestion").count(), 0); });
test("AC-9: accepted draft retains ordinary navigation guard", async t => { const ui = await open(t); await accept(ui.root).click(); let message; ui.page.once("dialog", async d => { message = d.message(); await d.dismiss(); }); await ui.root.getByRole("button", { name: "Back to topic" }).click(); assert.equal(message, "Discard the unsaved text?"); });
test("AC-10: acceptance and discard issue no topic mutation POST", async t => {
  for (const [name, action] of [["Accept", accept], ["Discard", discard]]) {
    await t.test(name, async t => {
      const ui = await open(t);
      await action(ui.root).click();
      assert.deepEqual(topicPosts(ui), []);
    });
  }
});
test("AC-11: explicit Save posts accepted text with selection and head", async t => {
  const ui = await open(t);
  await accept(ui.root).click();
  assert.deepEqual(topicPosts(ui), []);
  await saveRevision(ui);
  assertSingleSave(ui);
});
test("AC-12: first Save after acceptance posts null expectedHeadId", async t => {
  const ui = await open(t, { empty: true });
  await accept(ui.root).click();
  assert.deepEqual(topicPosts(ui), []);
  await saveRevision(ui);
  assertSingleSave(ui, null);
});
test("AC-13: rejected Save retains accepted editor text", async t => {
  const ui = await open(t, { intercept: async context => {
    if (await writing(context)) return true;
    if (context.request.method() === "POST" && context.url.pathname.endsWith("/outputs/Post/revisions")) {
      await context.route.fulfill(httpError(409));
      return true;
    }
    return false;
  } });
  await accept(ui.root).click();
  assert.deepEqual(topicPosts(ui), []);
  await saveRevision(ui);
  await ui.root.getByRole("alert").waitFor();
  assert.equal(await ui.area.inputValue(), "Suggested copy");
  assertSingleSave(ui);
});
test("AC-14: Accept unavailable during Save", async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const ui = await open(t, { intercept: async context => {
    if (await writing(context)) return true;
    if (context.request.method() === "POST" && context.url.pathname.endsWith("/outputs/Post/revisions")) {
      await gate;
      await context.route.fulfill(httpError(409));
      return true;
    }
    return false;
  } });
  await accept(ui.root).click();
  assert.deepEqual(topicPosts(ui), []);
  const save = saveRevision(ui);
  try {
    await ui.root.getByText("Saving revision…").waitFor();
    assert.equal(await accept(ui.root).count(), 0);
  } finally {
    release();
    await save;
  }
  assertSingleSave(ui);
});
test("AC-15: completed Save leaves no suggestion", async t => {
  const ui = await open(t);
  await accept(ui.root).click();
  assert.deepEqual(topicPosts(ui), []);
  await saveRevision(ui);
  assert.equal(await ui.root.getByTestId("writing-suggestion").count(), 0);
  assertSingleSave(ui);
});
