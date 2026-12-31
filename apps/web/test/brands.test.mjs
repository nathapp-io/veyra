// SPEC-027 in the browser: the Brands page, a topic's brand and the consent
// review. The built studio runs on a free loopback port and every API request
// is intercepted. Synthetic data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import nextConfig from "../next.config.mjs";
import { both, httpError, ok, post, studio, studioBase } from "./outputs-browser.mjs";

const brandId = (n) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const brand = (n, name, extra = {}) => ({
  id: brandId(n), name, revision: 1, voice: "Calm and plain.", readers: "Shop owners", examples: ["Synthetic example."],
  avoidWords: ["leverage"], avoidTopics: "Politics", topics: 0, ...extra,
});
const topic = both(60, "Synthetic branded topic", "Color");

/** A small brand API. `fail` answers the next write with a status. */
function api(brands = []) {
  const state = { brands, writes: [], fail: null, readFails: false, patches: [], posts: [], prepares: [], preparation: null, topicFail: null, hold: null };
  state.intercept = async ({ route, request, url }) => {
    const method = request.method(), path = url.pathname;
    const body = () => JSON.parse(request.postData());
    if (path.startsWith("/api/brands")) {
      if (method === "GET") { await route.fulfill(state.readFails ? httpError(503) : ok(state.brands)); return true; }
      state.writes.push({ method, path, body: request.postData() ? body() : null });
      if (state.hold) await state.hold;
      if (state.fail) { const status = state.fail; state.fail = null; await route.fulfill(httpError(status)); return true; }
      const id = path.split("/")[3];
      if (method === "POST") { const made = brand(90, body().name, body()); state.brands = [...state.brands, made]; await route.fulfill(ok(made, 201)); }
      if (method === "PUT") {
        const { revision, ...guide } = body(), old = state.brands.find((b) => b.id === id);
        const saved = { ...old, ...guide, revision: revision + 1 };
        state.brands = state.brands.map((b) => (b.id === id ? saved : b));
        await route.fulfill(ok(saved));
      }
      if (method === "DELETE") { state.brands = state.brands.filter((b) => b.id !== id); await route.fulfill(ok(null)); }
      return true;
    }
    if (path === "/api/topics" && method === "POST") {
      state.posts.push(body());
      if (state.topicFail) { const status = state.topicFail; state.topicFail = null; await route.fulfill(httpError(status)); return true; }
      await route.fulfill(ok({ id: topic.id, ...body() }, 201));
      return true;
    }
    if (method === "PATCH") {
      state.patches.push(body());
      if (state.topicFail) { const status = state.topicFail; state.topicFail = null; await route.fulfill(httpError(status)); return true; }
      const { brandId: id } = body();
      await route.fulfill(ok({ ...topic, ...(id ? { brandId: id } : {}) }));
      return true;
    }
    return false;
  };
  return state;
}
async function brandsPage(t, state, options = {}) {
  const h = await studio(t, { intercept: state.intercept, ...options });
  await h.page.goto(studioBase() + "/brands");
  await h.page.getByRole("heading", { level: 1, name: "Brands" }).waitFor();
  await h.page.getByText("Loading brands…").waitFor({ state: "hidden" });
  return h;
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
function dialogs(page, accept) {
  const seen = [];
  page.on("dialog", (d) => { seen.push(d.message()); return accept() ? d.accept() : d.dismiss(); });
  return seen;
}

test("R2 an empty page explains brands and a new one is saved", async (t) => {
  const state = api();
  const { page } = await brandsPage(t, state);
  await page.getByText(/A brand keeps your voice/).waitFor();
  assert.equal(await page.locator('#studio-rail [aria-current="page"]').innerText(), "Brands");
  await button(page, "New brand").click();
  await page.waitForFunction(() => document.activeElement?.textContent === "New brand");
  await button(page, "Save brand").click();
  await page.getByText("Give the brand a name.").waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), "brand-name");
  assert.equal(state.writes.length, 0);
  await page.getByLabel("Name", { exact: true }).fill("  Synthetic Brand ");
  await page.getByLabel("Voice").fill("Calm.\nPlain.");
  await page.getByLabel("Example post 1", { exact: true }).fill("One");
  await button(page, "Add an example post").click();
  await page.getByLabel("Example post 2", { exact: true }).fill("Two");
  await page.getByLabel("Words to avoid").fill("leverage\n\nLeverage\ngame changer ");
  await page.getByText("2 of 30 words").waitFor();
  await page.getByLabel("Hashtags").fill("tea #Tea\n two-part");
  await button(page, "Save brand").click();
  await page.getByText("“#two-part” cannot be a hashtag.").waitFor();
  await page.getByLabel("Hashtags").fill("tea #Tea\n #minuman");
  await page.getByText("2 of 10 hashtags").waitFor();
  await button(page, "Save brand").click();
  await page.getByText("Synthetic Brand saved.").waitFor();
  assert.deepEqual(state.writes, [{ method: "POST", path: "/api/brands", body: {
    name: "Synthetic Brand", voice: "Calm.\nPlain.", readers: "", examples: ["One", "Two"], avoidWords: ["leverage", "game changer"], avoidTopics: "", hashtags: ["#tea", "#minuman"] } }]);
  await page.getByRole("heading", { level: 2, name: "Synthetic Brand" }).waitFor();
  await page.waitForFunction(() => document.activeElement?.tagName === "H1");
});

test("R1 counters use code points and an over-long field is not sent", async (t) => {
  const state = api([brand(1, "First")]);
  const { page } = await brandsPage(t, state);
  await button(page, "Edit First").click();
  assert.equal(await page.locator("#brand-name").count(), 0, "a name is fixed");
  const readers = page.getByLabel("Readers");
  await readers.fill("\u{1F600}".repeat(300));
  await page.getByText("300 of 300 characters").first().waitFor();
  await readers.fill("\u{1F600}".repeat(301));
  assert.equal(await readers.getAttribute("aria-invalid"), "true");
  await button(page, "Save brand").click();
  await page.getByText("Shorten the readers.").waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), "brand-readers");
  assert.equal(state.writes.length, 0);
});

test("R2 a failed save, a taken name and a conflict keep the typed text", async (t) => {
  const state = api([brand(1, "First")]);
  const { page } = await brandsPage(t, state);
  let accept = false;
  const asked = dialogs(page, () => accept);
  await button(page, "New brand").click();
  await page.getByLabel("Name", { exact: true }).fill("FIRST");
  state.fail = 409;
  await button(page, "Save brand").click();
  await page.getByText("A brand with this name already exists. Choose another name.").waitFor();
  assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "FIRST");
  await button(page, "Cancel").click();
  assert.deepEqual(asked.splice(0), ["Discard unsaved changes?"]);
  accept = true;
  await button(page, "Cancel").click();
  await button(page, "Edit First").click();
  asked.length = 0;
  const voice = page.getByLabel("Voice");
  await voice.fill("Mine");
  state.fail = 503;
  await button(page, "Save brand").click();
  await page.getByText("The brand was not saved. Your text is still here. Try again.").waitFor();
  state.brands = [brand(1, "First", { revision: 5, voice: "Theirs" })];
  state.fail = 409;
  await button(page, "Save brand").click();
  await page.getByText("This brand was changed in another window. Your text is still here.").waitFor();
  assert.equal(await voice.inputValue(), "Mine");
  accept = false;
  await button(page, "Load the newer version").click();
  assert.deepEqual(asked, ["Replace your text with the newer version?"]);
  assert.equal(await voice.inputValue(), "Mine");
  accept = true;
  await button(page, "Load the newer version").click();
  await page.waitForFunction(() => document.querySelector("#brand-voice").value === "Theirs");
  await voice.fill("Merged");
  await button(page, "Save brand").click();
  await page.getByText("First saved.").waitFor();
  assert.equal(state.writes.at(-1).body.revision, 5);
});

test("R2 leaving with unsaved text asks first", async (t) => {
  const { page } = await brandsPage(t, api([brand(1, "First")]));
  let accept = false;
  const types = [];
  page.on("dialog", (d) => { types.push(d.type()); return accept ? d.accept() : d.dismiss(); });
  await button(page, "Edit First").click();
  await page.getByLabel("Voice").fill("Unsaved");
  await page.locator("#studio-rail").getByText("Topics", { exact: true }).click();
  await page.waitForTimeout(300);
  assert.deepEqual(types, ["beforeunload"]);
  assert.equal(await page.getByLabel("Voice").inputValue(), "Unsaved");
  accept = true;
  await page.locator("#studio-rail").getByText("Topics", { exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Topics" }).waitFor();
});

test("R2 deleting asks with the current number of topics", async (t) => {
  const state = api([brand(1, "First"), brand(2, "Second", { topics: 1 })]);
  const { page } = await brandsPage(t, state);
  await page.getByText("Used by 1 topic", { exact: true }).waitFor();
  await page.getByText("Not used yet").waitFor();
  let accept = false;
  const asked = dialogs(page, () => accept);
  state.brands = [brand(1, "First", { topics: 3 }), state.brands[1]];
  await button(page, "Delete First").click();
  for (let i = 0; i < 50 && asked.length === 0; i++) await page.waitForTimeout(20);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Delete First", "a refusal keeps focus");
  assert.deepEqual(asked, ["Delete First? 3 topics will continue without a brand. Runs that already started keep their copy."]);
  assert.equal(state.writes.length, 0);
  accept = true;
  state.fail = 503;
  await button(page, "Delete First").click();
  await page.getByText("First was not deleted. Try again.").waitFor();
  await button(page, "Delete First").click();
  // The list is right even when it cannot be read again.
  await page.getByText("First deleted.").waitFor();
  await button(page, "Edit First").waitFor({ state: "detached" });
  await button(page, "Edit Second").waitFor();
});

test("R6 the browser reaches both brand routes", async () => {
  const rules = await nextConfig.rewrites();
  for (const path of ["/brands", "/brands/:id"])
    assert.ok(rules.some((rule) => rule.source === "/api" + path && rule.destination === "http://127.0.0.1:8080" + path), path);
});

test("R2 the list shows a save although reading it again fails", async (t) => {
  const state = api([brand(1, "First")]);
  const { page } = await brandsPage(t, state);
  await button(page, "Edit First").click();
  await page.getByLabel("Voice").fill("Newer voice");
  state.readFails = true;
  await button(page, "Save brand").click();
  await page.getByText("First saved.").waitFor();
  await page.getByText("Newer voice").waitFor();
  await button(page, "Edit First").click();
  await page.getByLabel("Voice").fill("Newest voice");
  await button(page, "Save brand").click();
  await page.getByText("Newest voice").waitFor();
  assert.deepEqual(state.writes.map((w) => w.body.revision), [1, 2]);
});

test("R2 focus is never lost in the form", async (t) => {
  const state = api([brand(1, "First")]);
  const { page } = await brandsPage(t, state);
  await button(page, "Edit First").click();
  for (let n = 2; n <= 5; n++) {
    await button(page, "Add an example post").click();
    await page.waitForFunction((id) => document.activeElement.id === id, "brand-example-" + (n - 1));
  }
  assert.equal(await button(page, "Add an example post").count(), 0);
  state.fail = 503;
  await button(page, "Save brand").click();
  await page.waitForFunction(() => document.activeElement.getAttribute("role") === "alert");
});

test("R2 a failed read offers a retry", async (t) => {
  const state = api([brand(1, "First")]);
  state.readFails = true;
  const { page } = await brandsPage(t, state);
  await page.getByText("Brands could not be loaded.").waitFor();
  assert.equal(await button(page, "New brand").count(), 0);
  state.readFails = false;
  await button(page, "Retry").click();
  await button(page, "Edit First").waitFor();
});

test("R3 New topic sends the chosen brand and starts at No brand", async (t) => {
  const state = api([brand(1, "First")]);
  const { page } = await studio(t, { intercept: state.intercept });
  const open = () => button(page, "New topic").first().click();
  await open();
  const dialog = page.getByRole("dialog");
  const choice = dialog.getByLabel("Brand");
  assert.equal(await choice.inputValue(), "");
  await choice.selectOption({ label: "First" });
  await dialog.getByLabel("Title").fill("With a brand");
  await button(dialog, "Create topic").click();
  await dialog.waitFor({ state: "hidden" });
  await open();
  assert.equal(await choice.inputValue(), "");
  await dialog.getByLabel("Title").fill("Without");
  await button(dialog, "Create topic").click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(state.posts, [{ title: "With a brand", format: "Post", brandId: brandId(1) }, { title: "Without", format: "Post" }]);
});

test("R3 a brand deleted while New topic is open can be replaced", async (t) => {
  const state = api([brand(1, "First")]);
  const { page } = await studio(t, { intercept: state.intercept });
  await button(page, "New topic").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Brand").selectOption({ label: "First" });
  await dialog.getByLabel("Title").fill("Kept title");
  state.brands = [brand(2, "Second")];
  state.topicFail = 409;
  await button(dialog, "Create topic").click();
  await dialog.getByText("That brand was deleted. Choose another one or none.").waitFor();
  assert.equal(await dialog.getByLabel("Brand").inputValue(), "");
  assert.equal(await dialog.getByLabel("Title").inputValue(), "Kept title");
  await button(dialog, "Create topic").click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(state.posts.at(-1), { title: "Kept title", format: "Post" });
});

test("R3 a late brand answer keeps a newer title", async (t) => {
  const state = api([brand(1, "First")]);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const h = await studio(t, { active: [topic], intercept: async (call) => {
    if (call.request.method() !== "PATCH") return state.intercept(call);
    const change = JSON.parse(call.request.postData());
    if ("title" in change) { await call.route.fulfill(ok({ ...topic, ...change })); return true; }
    await held;
    return state.intercept(call);
  } });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  await h.detail().getByLabel("Brand").selectOption({ label: "First" });
  await button(h.page, "Rename").click();
  await h.page.getByLabel("Title").last().fill("Newer title");
  await button(h.page, "Save title").click();
  await h.page.getByRole("heading", { level: 1, name: "Newer title" }).waitFor();
  release();
  await h.page.waitForFunction(() => { const s = document.querySelector("#topic-brand"); return s && !s.disabled && s.value !== ""; });
  assert.equal(await h.page.locator("#topic-detail-heading").innerText(), "Newer title");
});

test("R3 no brand choice appears while no brand exists", async (t) => {
  const state = api();
  const h = await studio(t, { active: [topic], intercept: state.intercept });
  await h.waitForCollection([topic.id]);
  await button(h.page, "New topic").first().click();
  await h.page.getByRole("dialog").getByLabel("Title").waitFor();
  await h.page.waitForLoadState("networkidle");
  assert.equal(await h.page.getByRole("dialog").getByLabel("Brand").count(), 0);
  await button(h.page.getByRole("dialog"), "Cancel").click();
  await h.openTopic(topic.id);
  await h.page.waitForLoadState("networkidle");
  assert.equal(await h.detail().getByLabel("Brand").count(), 0);
});

test("R3 the Overview saves a brand at once and undoes a failed choice", async (t) => {
  const state = api([brand(1, "First"), brand(2, "Second")]);
  const h = await studio(t, { active: [topic], intercept: state.intercept });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  const choice = h.detail().getByLabel("Brand");
  await choice.waitFor();
  await h.detail().getByText("Applies to the next draft run.").waitFor();
  await choice.focus();
  await choice.selectOption({ label: "First" });
  await h.page.waitForFunction(() => { const s = document.querySelector("#topic-brand"); return !s.disabled && s.selectedOptions[0].text === "First"; });
  assert.equal(await h.page.evaluate(() => document.activeElement.id), "topic-brand", "focus stays on the choice");
  state.topicFail = 503;
  await choice.selectOption({ label: "Second" });
  await h.detail().getByText("The brand was not saved. Try again.").waitFor();
  await h.page.waitForFunction(() => document.querySelector("#topic-brand").selectedOptions[0].text === "First");
  state.topicFail = 409;
  state.brands = [brand(1, "First")];
  await choice.selectOption({ label: "Second" });
  await h.detail().getByText("That brand was deleted. Choose another one.").waitFor();
  await h.page.waitForFunction(() => document.querySelector("#topic-brand").options.length === 2);
  await choice.selectOption({ label: "No brand" });
  await h.page.waitForFunction(() => { const s = document.querySelector("#topic-brand"); return !s.disabled && s.value === ""; });
  assert.deepEqual(state.patches, [brandId(1), brandId(2), brandId(2), null].map((id) => ({ brandId: id })));
});

test("R3 an archived topic shows its brand as text", async (t) => {
  const shelved = { ...post(61, "Shelved"), brandId: brandId(1) };
  const h = await studio(t, { archived: [shelved], intercept: api([brand(1, "First")]).intercept });
  await h.page.goto(studioBase() + "/?archive=1");
  await h.waitForCollection([shelved.id]);
  await h.openTopic(shelved.id);
  await h.detail().getByText("Brand: First").waitFor();
  assert.equal(await h.detail().getByLabel("Brand").count(), 0);
});

for (const width of [320, 390, 1000, 1440])
  test(`the Brands page and its form fit at ${width} px`, async (t) => {
    const { page } = await brandsPage(t, api([brand(1, "A".repeat(80), { voice: "B".repeat(600) }), brand(2, "Second")]), { width });
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    assert.ok(await fits());
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/brands-${width}.png` });
    if (width < 900) {
      const boxes = await page.locator("#studio-rail nav > :not(.wide-only)").evaluateAll((els) => els.map((el) => { const b = el.getBoundingClientRect(); return { y: b.y, h: b.height, over: el.scrollWidth > el.clientWidth }; }));
      assert.equal(boxes.length, 5);
      assert.equal(new Set(boxes.map((b) => b.y)).size, 1);
      assert.ok(boxes.every((b) => b.h >= 44 && !b.over));
    }
    await button(page, "Edit Second").click();
    assert.ok(await fits());
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/brand-form-${width}.png`, fullPage: true });
  });
