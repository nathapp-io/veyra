// After bun run build. Synthetic data only, no API or external network.
import test from "node:test";
import assert from "node:assert/strict";
import {
  choice,
  post,
  revisionView,
  settled,
  studio,
  studioBase,
} from "./outputs-browser.mjs";

const one = post(1, "Open topic");
const old = post(2, "Archived topic");
const views = {
  [`${one.id}:Post`]: revisionView(one.id, "Post", {
    history: [],
    choices: [choice(1)],
  }),
};
const collections = { active: [one], archived: [old], views };
const rail = (page) => page.getByRole("navigation", { name: "Collections" });
const item = (page, name) => rail(page).getByText(name, { exact: true });
const fits = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

async function editPost(t, options = {}) {
  const h = await studio(t, { ...collections, ...options });
  await h.waitForCollection([one.id]);
  await h.openOutputs(one.id);
  await settled(h.page);
  return { ...h, draft: h.page.locator('[data-role="outputs-draft"]') };
}

test("a topic page keeps the rail and Topics leads back to the library", async (t) => {
  const { page, waitForCollection, openTopic } = await studio(t, collections);
  await waitForCollection([one.id]);
  await openTopic(one.id);
  assert.equal(await item(page, "Topics").getAttribute("aria-current"), "true");
  assert.equal(await page.locator(".topic-brand").count(), 0);
  await item(page, "Topics").click();
  await page.locator('[data-role="topic-detail"]').waitFor({ state: "hidden" });
  await page.getByRole("heading", { level: 1, name: "Topics" }).waitFor();
  assert.equal(new URL(page.url()).search, "");
  assert.equal(await item(page, "Topics").getAttribute("aria-current"), "page");
});

test("leaving a topic through the rail protects unsaved text", async (t) => {
  const { page, draft, detail } = await editPost(t);
  await draft.fill("Unsaved words");
  const messages = [];
  let accept = false;
  page.on("dialog", (d) => {
    messages.push(d.message());
    return accept ? d.accept() : d.dismiss();
  });
  await item(page, "Archive").click();
  assert.equal(messages.length, 1);
  assert.equal(await draft.inputValue(), "Unsaved words");
  assert.equal(await item(page, "Topics").getAttribute("aria-current"), "true");
  accept = true;
  await item(page, "Archive").click();
  await detail().waitFor({ state: "hidden" });
  await page.getByRole("heading", { level: 1, name: "Archive" }).waitFor();
  assert.equal(messages.length, 2);
});

test("the address follows the collection and survives a reload", async (t) => {
  const { page, waitForCollection } = await studio(t, collections);
  await waitForCollection([one.id]);
  await page.goto(studioBase() + "/?archive=1");
  await waitForCollection([old.id]);
  await page.getByRole("heading", { level: 1, name: "Archive" }).waitFor();
  assert.equal(new URL(page.url()).search, "?archive=1");
  await page.reload();
  await waitForCollection([old.id]);
  await item(page, "Topics").click();
  await waitForCollection([one.id]);
  assert.equal(new URL(page.url()).search, "");
  await item(page, "Archive").click();
  await waitForCollection([old.id]);
  assert.equal(new URL(page.url()).search, "?archive=1");
});

test("a phone shows the rail as one bottom row clear of the page", async (t) => {
  const { page, waitForCollection } = await studio(t, {
    ...collections,
    active: [one, post(3, "Third"), post(4, "Fourth"), post(5, "Fifth")],
    width: 390,
    height: 700,
  });
  await waitForCollection([one.id, post(3).id, post(4).id, post(5).id]);
  assert.equal(
    await page.getByRole("button", { name: "Open navigation" }).count(),
    0,
  );
  const boxes = await Promise.all(
    ["Topics", "Archive", "Social studio", "Nax-AI"].map((name) =>
      item(page, name).boundingBox(),
    ),
  );
  assert.equal(new Set(boxes.map((b) => Math.round(b.y))).size, 1);
  assert.ok(boxes.every((b) => b.height >= 44 && b.y > 600));
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  const footer = await page.locator("footer").boundingBox();
  const bar = await page.locator("#studio-rail").boundingBox();
  assert.ok(footer.y + footer.height <= bar.y);
  assert.ok(await fits(page));
});

for (const width of [390, 1000])
  test("a Post editor fits beside the rail at " + width + " px", async (t) => {
    const { page, draft } = await editPost(t, { width });
    await draft.waitFor();
    assert.ok(await rail(page).isVisible());
    assert.ok(await fits(page));
  });

test("Nax-AI opens over a topic and Escape closes only the dialog", async (t) => {
  const { page, waitForCollection, openTopic, detail } = await studio(
    t,
    collections,
  );
  await waitForCollection([one.id]);
  await openTopic(one.id);
  await item(page, "Nax-AI").click();
  const dialog = page.locator("dialog.ai-dialog");
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(await detail().isVisible(), true);
});
