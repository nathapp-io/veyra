// After bun run build. Synthetic data only, no API or external network.
import test from "node:test";
import assert from "node:assert/strict";
import {
  choice,
  revisionEntry,
  revisionView,
  studio,
  studioBase,
  video,
} from "./outputs-browser.mjs";

const topic = video(71, "Does Ethernet beat Wi-Fi at home?", "Documentary");
async function open(t, { history = [], archived = false, ...size } = {}) {
  const h = await studio(t, {
    ...(archived ? { archived: [topic] } : { active: [topic] }),
    views: {
      [topic.id + ":Video"]: revisionView(topic.id, "Video", {
        history,
        choices: [choice(1)],
      }),
    },
    ...size,
  });
  await h.page.goto(
    studioBase() +
      "/?topic=" +
      topic.id +
      "&section=video" +
      (archived ? "&archive=1" : ""),
  );
  const messages = [];
  const answers = [];
  h.page.on("dialog", (d) => {
    messages.push(d.message());
    return answers.shift() ? d.accept() : d.dismiss();
  });
  return {
    ...h,
    messages,
    answers,
    editor: h.page.locator('[data-role="storyboard-editor"]'),
    plain: h.page.locator('[data-role="outputs-draft"]'),
    line: h.page.getByLabel("Spoken line"),
    asPlain: h.button("Write as plain text instead"),
  };
}

test("an empty storyboard opens with its five scenes in the topic's style", async (t) => {
  const { page, editor, plain, line } = await open(t);
  await editor.waitFor();
  assert.deepEqual(
    await page.locator('[data-role="storyboard-scene-tab"]').allTextContents(),
    ["Hook", "Setup", "Change", "Result", "Takeaway"],
  );
  assert.equal(await page.getByLabel("Treatment").inputValue(), "Documentary");
  assert.equal(await line.inputValue(), "");
  assert.equal(await plain.count(), 0);
  assert.equal(
    await page.locator('[data-role="storyboard-issues"]').count(),
    0,
  );
  assert.equal(
    await page.locator('[data-role="outputs-save"]').isDisabled(),
    true,
  );
});

test("the hint leads to Generate draft and gives way to corrections", async (t) => {
  const { page, line, editor } = await open(t);
  await editor.waitFor();
  const hint = page.locator('[data-role="storyboard-hint"]');
  await hint.waitFor();
  await line.fill("Is a cable worth it?");
  await page.locator('[data-role="storyboard-issues"]').waitFor();
  assert.equal(await hint.count(), 0);
});

test("Generate draft in the hint opens the guided studio without a warning", async (t) => {
  const { page, editor, messages } = await open(t);
  await editor.waitFor();
  await page
    .locator('[data-role="storyboard-hint"]')
    .getByRole("button", { name: "Generate draft", exact: true })
    .click();
  await page.waitForFunction(() => location.search.includes("section=studio"));
  assert.deepEqual(messages, []);
});

test("leaving an untouched storyboard asks nothing, leaving a changed one asks", async (t) => {
  const { page, button, editor, line, messages } = await open(t);
  await editor.waitFor();
  await button("Research").click();
  await page.waitForFunction(() =>
    location.search.includes("section=research"),
  );
  assert.deepEqual(messages, []);
  await button("Storyboard").click();
  await line.fill("Unsaved line");
  await button("Research").click();
  assert.equal(messages.length, 1);
  assert.equal(await line.inputValue(), "Unsaved line");
});

test("plain text stays available and survives a reload of drafts", async (t) => {
  const { page, button, editor, plain, asPlain, messages } = await open(t);
  await editor.waitFor();
  await asPlain.click();
  await plain.waitFor();
  assert.deepEqual(messages, []);
  assert.equal(await editor.count(), 0);
  const reread = page.waitForResponse((r) => r.url().endsWith("/revisions"));
  await button("Reload drafts").click();
  await reread;
  await page.getByText("Refreshing revisions…").waitFor({ state: "detached" });
  assert.equal(await plain.isVisible(), true);
  assert.equal(await editor.count(), 0);
  await button("Start storyboard").click();
  await editor.waitFor();
  // Scenes opened again are as untouched as the first time.
  await page.locator('[data-role="storyboard-hint"]').waitFor();
  await button("Research").click();
  await page.waitForFunction(() =>
    location.search.includes("section=research"),
  );
  assert.deepEqual(messages, []);
});

test("switching to plain text asks before dropping written scenes", async (t) => {
  const { editor, line, plain, asPlain, messages, answers } = await open(t);
  await editor.waitFor();
  await line.fill("Keep me");
  await asPlain.click();
  assert.equal(messages.length, 1);
  assert.equal(await line.inputValue(), "Keep me");
  answers.push(true);
  await asPlain.click();
  await plain.waitFor();
  assert.equal(await plain.inputValue(), "");
});

test("a saved plain script still opens as plain text", async (t) => {
  const { plain, editor, asPlain } = await open(t, {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Video",
        version: 1,
        briefVersion: 1,
        text: "An older script",
      }),
    ],
  });
  await plain.waitFor();
  assert.equal(await editor.count(), 0);
  assert.equal(await asPlain.count(), 0);
});

test("an archived topic without a script is unchanged", async (t) => {
  const { plain, editor } = await open(t, { archived: true });
  await plain.waitFor();
  assert.equal(await editor.count(), 0);
});

for (const width of [320, 390, 1000])
  test("the empty storyboard fits at " + width + " px", async (t) => {
    const { page, editor } = await open(t, { width });
    await editor.waitFor();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  });
