// After bun run build. Synthetic boards only, no API or external network.
import test from "node:test";
import assert from "node:assert/strict";
import { studio, studioBase } from "./brief-browser.mjs";

const account = (id, brand = "Example") => ({
  id,
  brand,
  name: id,
  network: "instagram",
  language: "English",
  paused: false,
});
const board = (changes = {}) => ({
  version: 1,
  brands: ["Example"],
  accounts: [account("one"), account("two")],
  posts: [],
  inbox: [],
  stale: [],
  durable: false,
  live: false,
  ...changes,
});
const delivery = (changes = {}) => ({
  id: "p1",
  plan: "plan",
  account: "one",
  title: "Mint",
  text: "Grow mint",
  at: "2025-04-02T01:00:00.000Z",
  state: "draft",
  metrics: [],
  history: [],
  ...changes,
});
async function open(t, data, path = "/social") {
  const { page } = await studio(t, { width: 390, height: 844 });
  await page.route("**/api/social**", (route) =>
    route.request().url().endsWith("/social/health")
      ? route.fulfill({ status: 503, json: { ret: 1 } })
      : route.fulfill({ json: { ret: 0, data } }),
  );
  await page.goto(studioBase() + path);
  await page.getByRole("heading", { name: "Social studio" }).waitFor();
  return page;
}

test("dates are plain and the time zone is stated once", async (t) => {
  const page = await open(
    t,
    board({ posts: [delivery()] }),
    "/social?section=Posts",
  );
  await page.getByText("Wed 2 Apr 2025, 9:00 am", { exact: true }).waitFor();
  assert.equal(
    await page.getByText("All times are Malaysia time (MYT, UTC+8).").count(),
    1,
  );
  assert.equal(await page.getByText("MYT · UTC+8").count(), 0);
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await page
    .getByRole("heading", { name: "Wed 2 Apr 2025", exact: true })
    .waitFor();
  assert.equal(await page.getByText(/Week of/).count(), 0);
});

test("the demo badge explains itself and live stays visible", async (t) => {
  const page = await open(t, board());
  const note = page.getByText(/cleared when the API restarts/);
  assert.equal(await note.isVisible(), false);
  await page.locator(".demo-note summary").click();
  assert.equal(await note.isVisible(), true);
  assert.equal(await page.getByText("Live controls enabled").count(), 0);
  const live = await open(t, board({ durable: true, live: true }));
  await live.getByText("Live controls enabled", { exact: true }).waitFor();
  assert.equal(await live.locator(".demo-note").count(), 0);
});
test("posted status counts destinations hidden by a filter", async (t) => {
  const posts = [
    delivery(),
    delivery({ id: "p2", account: "two", state: "recorded" }),
    delivery({ id: "p3", account: "two", state: "cancelled" }),
  ];
  const page = await open(
    t,
    board({ posts }),
    "/social?section=Posts&status=draft",
  );
  await page.getByText("1 of 2 posted", { exact: true }).waitFor();
  assert.equal(await page.getByText("Not posted yet").count(), 0);
});
for (const [state, text] of [
  ["draft", "Not posted yet"],
  ["recorded", "Posted to all 2"],
])
  test("posted status reads " + text, async (t) => {
    const posts = [
      delivery({ state }),
      delivery({ id: "p2", account: "two", state }),
    ];
    const page = await open(t, board({ posts }), "/social?section=Posts");
    await page.getByText(text, { exact: true }).first().waitFor();
    assert.equal(await page.getByText(text, { exact: true }).count(), 2);
  });

const chips = (page) =>
  page.getByRole("group", { name: "Post counts" }).getByRole("button");

test("count chips hide zeros, stay on one line and toggle the filter", async (t) => {
  const posts = [
    delivery(),
    delivery({ id: "p2", plan: "b", title: "Basil", state: "recorded" }),
    delivery({ id: "p3", plan: "c", title: "Thyme", state: "scheduled" }),
  ];
  const page = await open(t, board({ posts }), "/social?section=Posts");
  await chips(page).first().waitFor();
  assert.deepEqual(await chips(page).allTextContents(), [
    "Drafts · 1",
    "Scheduled · 1",
    "Due now · 1",
    "Recorded · 1",
  ]);
  const tops = await chips(page).evaluateAll((all) =>
    all.map((el) => el.getBoundingClientRect().top),
  );
  assert.equal(new Set(tops).size, 1);
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  const drafts = page.getByRole("button", { name: "Drafts · 1", exact: true });
  await drafts.click();
  assert.equal(await drafts.getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByLabel("Status filter").inputValue(), "draft");
  await page
    .getByRole("heading", { name: "Basil" })
    .waitFor({ state: "detached" });
  await drafts.click();
  assert.equal(await page.getByLabel("Status filter").inputValue(), "");
  await page.getByRole("heading", { name: "Basil" }).waitFor();
});
test("an active chip stays when its count is zero", async (t) => {
  const page = await open(
    t,
    board({ posts: [delivery()] }),
    "/social?section=Posts&status=recorded",
  );
  await page.getByText("No matching posts").waitFor();
  assert.deepEqual(await chips(page).allTextContents(), [
    "Drafts · 1",
    "Recorded · 0",
  ]);
  await page.getByRole("button", { name: "Recorded · 0" }).press("Enter");
  await page.getByRole("heading", { name: "Mint" }).waitFor();
  assert.deepEqual(await chips(page).allTextContents(), ["Drafts · 1"]);
  assert.equal(
    await page.evaluate(() => document.activeElement.ariaLabel),
    "Status filter",
    "the chip is gone, so focus moves to the filter it changed",
  );
});
test("a board without posts shows no counts", async (t) => {
  const page = await open(t, board(), "/social?section=Posts");
  await page.getByText("No matching posts").waitFor();
  assert.equal(
    await page.getByRole("group", { name: "Post counts" }).count(),
    0,
  );
});

test("empty Analytics says what to do next", async (t) => {
  const page = await open(
    t,
    board({ posts: [delivery()] }),
    "/social?section=Analytics",
  );
  await page.getByRole("heading", { name: "No posted links yet" }).waitFor();
  assert.equal(await page.getByRole("progressbar").count(), 0);
  assert.equal(await page.getByRole("button", { name: "24 hours" }).count(), 0);
  assert.equal(
    await page.getByRole("button", { name: "Download private report" }).count(),
    0,
  );
  await page.getByText("Import historical post by URL").waitFor();
  await page.getByRole("button", { name: "Open Posts", exact: true }).click();
  await page.getByRole("heading", { name: "Mint" }).waitFor();
});
test("a filtered empty Analytics does not claim nothing was posted", async (t) => {
  const page = await open(
    t,
    board({ posts: [delivery({ state: "recorded" })] }),
    "/social?section=Analytics&account=two",
  );
  await page
    .getByRole("heading", { name: "No posted links in this selection" })
    .waitFor();
  await page.getByLabel("Account filter").selectOption("one");
  await page.getByRole("progressbar").waitFor();
});
test("a campaign without a recorded post shows no progress bar", async (t) => {
  const page = await open(
    t,
    board({ posts: [delivery({ campaign: "Spring" })] }),
    "/social?section=Campaigns",
  );
  await page.getByText("No recorded posts to measure yet.").waitFor();
  assert.equal(await page.getByRole("progressbar").count(), 0);
});

const setup = (page) =>
  page.getByRole("button", { name: "Guided setup", exact: true });

test("a first visit opens guided setup and closes it after the first account", async (t) => {
  const data = board({ brands: [], accounts: [] });
  const page = await open(t, data);
  await page
    .getByRole("heading", { name: "Set up your first account" })
    .waitFor();
  assert.equal(await setup(page).getAttribute("aria-expanded"), "true");
  assert.equal(await page.getByLabel("Setup destination").count(), 0);
  assert.equal(
    await page
      .getByRole("link", { name: "Try the demo first" })
      .getAttribute("href"),
    "/social/demo",
  );
  data.brands = ["Example"];
  await page.getByLabel("Brand name").fill("Example");
  await page.getByRole("button", { name: "Add brand" }).click();
  await page.getByLabel("Handle or Page name").fill("one");
  assert.equal(await setup(page).getAttribute("aria-expanded"), "true");
  data.accounts = [account("one")];
  await page.getByRole("button", { name: "Add account" }).click();
  await page.getByRole("button", { name: "Pause account" }).waitFor();
  assert.equal(await setup(page).getAttribute("aria-expanded"), "false");
});
test("a brand without accounts is not a first visit when other accounts exist", async (t) => {
  const page = await open(
    t,
    board({ brands: ["Example", "Garden"] }),
    "/social?section=Accounts",
  );
  await page.getByLabel("Brand filter").selectOption("Garden");
  assert.equal(await setup(page).getAttribute("aria-expanded"), "false");
  assert.equal(
    await page
      .getByRole("heading", { name: "Set up your first account" })
      .count(),
    0,
  );
});

test("the composer offers no tags made from common words", async (t) => {
  const page = await open(t, board());
  await page.getByRole("button", { name: "＋ New post" }).click();
  await page.getByLabel("Starting copy").fill("We converted it. Here is how.");
  await page.getByLabel("Instagram · one · English").check();
  await page.getByRole("button", { name: "Improve one" }).waitFor();
  assert.equal(await page.getByText("Quick tags").count(), 0);
  assert.equal(await page.getByRole("button", { name: /^#/ }).count(), 0);
});

for (const [name, path, toggle] of [
  ["reopened by hand", "/social", true],
  ["opened from a setup link", "/social?setup=1", false],
])
  test("setup " + name + " still closes after the first account", async (t) => {
    const data = board({ accounts: [] });
    const page = await open(
      t,
      data,
      toggle ? path + "?section=Accounts" : path,
    );
    await page
      .getByRole("heading", { name: "Set up your first account" })
      .waitFor();
    if (toggle) {
      await setup(page).click();
      assert.equal(await setup(page).getAttribute("aria-expanded"), "false");
      await setup(page).click();
    }
    assert.equal(await setup(page).getAttribute("aria-expanded"), "true");
    await page.getByLabel("Handle or Page name").fill("one");
    data.accounts = [account("one")];
    await page.getByRole("button", { name: "Add account" }).click();
    await page.getByRole("button", { name: "Pause account" }).waitFor();
    assert.equal(await setup(page).getAttribute("aria-expanded"), "false");
  });
