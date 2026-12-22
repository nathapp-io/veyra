import test from "node:test";
import assert from "node:assert/strict";
import { studio, post, both, choice, revisionEntry, revisionView } from "./outputs-browser.mjs";

function history(topic, texts = ["Current", "Middle", "Older"], flagged = false) {
  return texts.map((text, index) => revisionEntry({ topicId: topic.id, kind: "Post", version: texts.length - index, briefVersion: texts.length - index, text, needsReview: flagged && index === texts.length - 1, revision: 200 + index }));
}
async function opened(t, { width = 1440, texts, flagged = false } = {}) {
  const topic = both(1, "Comparison topic");
  const view = revisionView(topic.id, "Post", { history: history(topic, texts, flagged), choices: [choice(3), choice(2), choice(1)] });
  const ui = await studio(t, { width, active: [topic], views: { [`${topic.id}:Post`]: view, [`${topic.id}:Video`]: revisionView(topic.id, "Video") } });
  await ui.waitForCollection([topic.id]);
  await ui.openOutputs(topic.id);
  await ui.outputs().locator('[data-role="outputs-history"]').waitFor();
  return { ...ui, outputs: ui.outputs(), topic };
}

test("AC-1 and AC-2: Compare controls only target saved older Post revisions", async (t) => {
  const topic = post(1, "Versions");
  const one = revisionView(topic.id, "Post", { history: history(topic, ["Only"]), choices: [choice(1)] });
  const ui = await studio(t, { active: [topic], views: { [`${topic.id}:Post`]: one } });
  await ui.waitForCollection([topic.id]); await ui.openOutputs(topic.id);
  assert.equal(await ui.outputs().getByRole("button", { name: /^Compare/ }).count(), 0);
});

test("AC-2 through AC-8: comparison is saved-only, safe, side-specific and restores focus", async (t) => {
  const { page, outputs } = await opened(t, { flagged: true });
  const compare = (v) => outputs.getByRole("button", { name: `Compare r${v}`, exact: true });
  assert.deepEqual((await outputs.locator('[data-role="outputs-history"] .outputs-compare-button').allTextContents()).map(x => x.trim()), ["Compare r2", "Compare r1"]);
  const draft = outputs.locator('[data-role="outputs-draft"]');
  await draft.fill("unsaved markdown");
  await compare(1).focus(); await page.keyboard.press("Enter");
  const pair = outputs.locator('[data-role="post-comparison"]');
  await pair.waitFor();
  assert.deepEqual(await pair.locator('[data-role="comparison-side"] h4').allTextContents(), ["r1 · Brief 1", "r3 · Brief 3"]);
  assert.equal(await pair.getByText("Current", { exact: true }).count(), 1);
  assert.equal(await pair.locator('[data-role="needs-review"]').count(), 1);
  assert.equal(await pair.locator("b").count(), 0);
  assert.equal(await draft.inputValue(), "unsaved markdown");
  await compare(2).click();
  assert.equal(await draft.inputValue(), "unsaved markdown");
  const close = pair.getByRole("button", { name: "Close comparison" });
  await close.click();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Compare r2");
  await compare(1).click();
  await pair.getByRole("button", { name: "Close comparison" }).click();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Compare r1");
});

test("AC-5: multiline markup in saved comparison remains literal text", async (t) => {
  const { outputs } = await opened(t, { texts: ["Head", "Middle", "<b>old</b>\nsecond"] });
  await outputs.getByRole("button", { name: "Compare r1", exact: true }).click();
  const text = outputs.locator('[data-role="post-comparison"] [data-part="comparison-text"]').first();
  assert.equal(await text.textContent(), "<b>old</b>\nsecond");
  assert.equal(await outputs.locator('[data-role="post-comparison"] b').count(), 0);
});

test("AC-9 and AC-10: successful reload and save close comparison", async (t) => {
  const { outputs } = await opened(t);
  await outputs.getByRole("button", { name: "Compare r1", exact: true }).click();
  await outputs.getByRole("button", { name: "Reload outputs", exact: true }).click();
  await outputs.locator('[data-role="post-comparison"]').waitFor({ state: "hidden" });
  await outputs.getByRole("button", { name: "Compare r1", exact: true }).click();
  await outputs.locator('[data-role="outputs-draft"]').fill("New saved revision");
  await outputs.getByRole("button", { name: "Save revision", exact: true }).click();
  await outputs.locator('[data-role="post-comparison"]').waitFor({ state: "hidden" });
});

test("AC-11: leaving and returning to Post does not reopen comparison", async (t) => {
  const { outputs } = await opened(t);
  await outputs.getByRole("button", { name: "Compare r1", exact: true }).click();
  await outputs.getByRole("button", { name: "Video", exact: true }).click();
  await outputs.getByRole("button", { name: "Post", exact: true }).click();
  assert.equal(await outputs.locator('[data-role="post-comparison"]').count(), 0);
});

test("AC-12 through AC-15: responsive text layout, wrapping and touch target", async (t) => {
  const { page, outputs } = await opened(t, { width: 390, texts: ["x".repeat(4000), "middle", "older"] });
  const button = outputs.getByRole("button", { name: "Compare r1", exact: true });
  assert.ok((await button.boundingBox()).height >= 44);
  await button.click();
  const pair = outputs.locator('[data-role="post-comparison"]');
  const measurements = await pair.evaluate(el => {
    const boxes = [...el.querySelectorAll('[data-role="comparison-side"]')].map(x => x.getBoundingClientRect());
    return { stacked: boxes[0].top < boxes[1].top, overflow: document.documentElement.scrollWidth > innerWidth };
  });
  assert.equal(measurements.stacked, true); assert.equal(measurements.overflow, false);
  await page.setViewportSize({ width: 768, height: 900 });
  const sideBySide = await pair.evaluate(el => {
    const boxes = [...el.querySelectorAll('[data-role="comparison-side"]')].map(x => x.getBoundingClientRect());
    return boxes[0].left < boxes[1].left && Math.abs(boxes[0].top - boxes[1].top) < 2;
  });
  assert.equal(sideBySide, true);
});
