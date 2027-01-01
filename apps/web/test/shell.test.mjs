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
const rail = (page) => page.getByRole("navigation", { name: "Main" });
const item = (page, name) => rail(page).getByText(name, { exact: true });
const fits = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

// Wait for the address the page settles on. Back and in-page changes reach the
// test a moment after the click, so one immediate read can see the old one.
const address = (page, search) =>
  page.waitForFunction((expected) => location.search === expected, search);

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
  await address(page, "");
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
  await address(page, "?archive=1");
  await page.reload();
  await waitForCollection([old.id]);
  await item(page, "Topics").click();
  await waitForCollection([one.id]);
  await address(page, "");
  await item(page, "Archive").click();
  await waitForCollection([old.id]);
  await address(page, "?archive=1");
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
    ["Review", "Topics", "Brands", "Social studio", "Nax-AI"].map((name) =>
      item(page, name).boundingBox(),
    ),
  );
  assert.equal(new Set(boxes.map((b) => Math.round(b.y))).size, 1);
  assert.ok(boxes.every((b) => b.height >= 44 && b.y > 600));
  assert.equal(await item(page, "Archive").isVisible(), false);
  await page.getByRole("button", { name: "Show archive" }).click();
  await page.getByRole("heading", { level: 1, name: "Archive" }).waitFor();
  await page.getByRole("button", { name: "Show topics" }).click();
  await page.getByRole("heading", { level: 1, name: "Topics" }).waitFor();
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

const board = (changes = {}) => ({
  version: 1,
  brands: ["Example"],
  accounts: [
    {
      id: "one",
      brand: "Example",
      name: "one",
      network: "instagram",
      language: "English",
      paused: false,
    },
  ],
  posts: [],
  inbox: [],
  stale: [],
  durable: false,
  live: false,
  ...changes,
});
async function social(t, { path = "/social", data = board(), ...size } = {}) {
  const { page } = await studio(t, { ...collections, ...size });
  await page.route("**/api/social**", (route) =>
    data
      ? route.fulfill({ json: { ret: 0, data } })
      : route.fulfill({ status: 401, json: { ret: 1 } }),
  );
  await page.goto(studioBase() + path);
  return page;
}

for (const [name, options, ready] of [
  ["Social Studio", {}, "＋ New post"],
  ["Demo Mode", { path: "/social/demo" }, "Reset demo"],
  ["the owner key page", { data: null }, "Retry"],
])
  test(name + " shows the rail with links back to the library", async (t) => {
    const page = await social(t, options);
    await page.getByRole("button", { name: ready }).waitFor();
    assert.equal(
      await item(page, "Social studio").getAttribute("aria-current"),
      "page",
    );
    assert.equal(await item(page, "Topics").getAttribute("href"), "/");
    assert.equal(
      await item(page, "Archive").getAttribute("href"),
      "/?archive=1",
    );
    assert.equal(await page.title(), "Social studio · Veyra");
  });

test("Social studio opens in the same tab from the library", async (t) => {
  const { page, waitForCollection } = await studio(t, collections);
  await waitForCollection([one.id]);
  await page.route("**/api/social**", (route) =>
    route.fulfill({ json: { ret: 0, data: board() } }),
  );
  assert.equal(await item(page, "Social studio").getAttribute("target"), null);
  await item(page, "Social studio").click();
  await page.getByRole("button", { name: "＋ New post" }).waitFor();
  await page
    .getByRole("heading", { level: 1, name: "Social studio" })
    .waitFor();
});

test("leaving an unfinished Social draft through the rail asks first", async (t) => {
  const page = await social(t);
  await page.getByRole("button", { name: "＋ New post" }).click();
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("Half written");
  // The click settles only once the browser's leave warning is answered.
  const types = [];
  page.once("dialog", (dialog) => {
    types.push(dialog.type());
    return dialog.dismiss();
  });
  await item(page, "Topics").click();
  assert.deepEqual(types, ["beforeunload"]);
  assert.equal(await title.inputValue(), "Half written");
});

test("Social Studio has one header, Nax-AI in place and a demo link", async (t) => {
  const page = await social(t);
  await page.getByRole("button", { name: "＋ New post" }).waitFor();
  assert.equal(await page.locator(".wordmark").count(), 0);
  assert.equal(
    await page
      .locator(".time-note")
      .getByRole("link", { name: "Try Demo Mode" })
      .getAttribute("href"),
    "/social/demo",
  );
  const before = page.url();
  await item(page, "Nax-AI").click();
  await page.locator("dialog.ai-dialog").waitFor();
  assert.equal(page.url(), before);
});

for (const path of ["/social", "/social/demo"])
  for (const width of [390, 1000])
    test(path + " fits beside the rail at " + width + " px", async (t) => {
      const page = await social(t, { path, width });
      await item(page, "Social studio").waitFor();
      await page.getByRole("heading", { level: 1 }).waitFor();
      assert.ok(await fits(page));
    });

const jobs = (page) =>
  page.getByRole("navigation", { name: "Social workspace" });
const tab = (page, name) => page.getByRole("button", { name, exact: true });
const section = (page, name) =>
  page.waitForFunction(
    (expected) =>
      new URLSearchParams(location.search).get("section") === expected,
    name,
  );

test("Social sections are grouped by job and none is hidden", async (t) => {
  const page = await social(t);
  await tab(page, "Plan").waitFor();
  assert.deepEqual(await jobs(page).getByRole("button").allTextContents(), [
    "Overview",
    "Plan",
    "Create",
    "Engage",
    "Learn",
    "Settings",
  ]);
  assert.equal(await tab(page, "More tools").count(), 0);
  for (const [group, sections] of [
    ["Overview", ["Overview"]],
    ["Plan", ["Calendar", "Weekly plan", "Campaigns", "Ideas"]],
    ["Create", ["Posts", "Media"]],
    ["Engage", ["Inbox"]],
    ["Learn", ["Analytics", "Weekly brief", "Experiments"]],
    ["Settings", ["Accounts", "Automatic reminders"]],
  ]) {
    await tab(page, group).click();
    await section(page, sections[0]);
    assert.equal(await tab(page, group).getAttribute("aria-pressed"), "true");
    const row = page.getByRole("navigation", { name: group + " sections" });
    if (sections.length === 1) assert.equal(await row.count(), 0);
    else
      assert.deepEqual(
        await row.getByRole("button").allTextContents(),
        sections,
      );
  }
});

test("Back restores the section and its group", async (t) => {
  const page = await social(t);
  const pressed = (name) =>
    page.getByRole("button", { name, exact: true, pressed: true }).waitFor();
  await tab(page, "Learn").click();
  await tab(page, "Experiments").click();
  await tab(page, "Plan").click();
  await pressed("Calendar");
  await page.goBack();
  await section(page, "Experiments");
  await pressed("Experiments");
  await pressed("Learn");
  await page.goBack();
  await section(page, "Analytics");
  await pressed("Analytics");
  await pressed("Learn");
});

test("Engage counts open conversations and composing belongs to Create", async (t) => {
  const message = (id, closed) => ({
    id,
    account: "one",
    kind: "comment",
    text: "Question",
    reply: "",
    closed,
  });
  const page = await social(t, {
    data: board({
      inbox: [message("a", false), message("b", false), message("c", true)],
    }),
  });
  await tab(page, "Engage · 2").waitFor();
  await tab(page, "＋ New post").click();
  await page.getByLabel("Starting copy").waitFor();
  assert.equal(await tab(page, "Create").getAttribute("aria-pressed"), "true");
  await tab(page, "Create").click();
  await section(page, "Posts");
});

test("the groups stay on one line on a small phone", async (t) => {
  const inbox = Array.from({ length: 12 }, (_, i) => ({
    id: "m" + i,
    account: "one",
    kind: "comment",
    text: "Question",
    reply: "",
    closed: false,
  }));
  const page = await social(t, { width: 320, data: board({ inbox }) });
  await tab(page, "Engage · 12").waitFor();
  const [tops, clear] = await jobs(page).evaluate((nav) => [
    Array.from(nav.children, (el) => el.getBoundingClientRect().top),
    nav.scrollWidth <= nav.clientWidth,
  ]);
  assert.equal(new Set(tops).size, 1);
  assert.ok(clear);
  assert.ok(await fits(page));
});

// Linux and Android fonts run wider than macOS, so cover a wide face as well.
for (const [width, font] of [
  [320, ""],
  [390, ""],
  [320, "Verdana, 'DejaVu Sans', sans-serif"],
])
  test(
    "the Social title reads on one line at " +
      width +
      " px" +
      (font && " in a wide font"),
    async (t) => {
      const page = await social(t, { width });
      await tab(page, "＋ New post").waitFor();
      if (font)
        await page.addStyleTag({
          content: "* { font-family: " + font + " !important; }",
        });
      const title = await page
        .getByRole("heading", { level: 1, name: "Social studio" })
        .boundingBox();
      const video = await tab(page, "Create AI video").boundingBox();
      const compose = await tab(page, "＋ New post").boundingBox();
      assert.ok(title.height < 60, "title height " + title.height);
      assert.equal(Math.round(video.y), Math.round(compose.y));
      assert.ok(video.y >= title.y + title.height);
      assert.ok(await fits(page));
    },
  );

for (const [from, to, search] of [
  ["Topics", "Archive", ""],
  ["Archive", "Topics", "?archive=1"],
])
  test(
    "Back after leaving a topic from " + from + " for " + to + " shows " + from,
    async (t) => {
      const { page, waitForCollection, openTopic } = await studio(
        t,
        collections,
      );
      const [first, second] = from === "Topics" ? [one, old] : [old, one];
      await waitForCollection([one.id]);
      if (from === "Archive") await page.goto(studioBase() + "/?archive=1");
      await waitForCollection([first.id]);
      await openTopic(first.id);
      await item(page, to).click();
      await waitForCollection([second.id]);
      await page.goBack();
      await waitForCollection([first.id]);
      await address(page, search);
      await page
        .getByRole("heading", { level: 1, name: from, exact: true })
        .waitFor();
    },
  );

test("a dead link into the archive still names the archive", async (t) => {
  const { page, waitForCollection } = await studio(t, collections);
  await page.goto(studioBase() + "/?topic=" + post(9).id + "&archive=1");
  await waitForCollection([old.id]);
  await page.waitForFunction(() => !location.search.includes("topic="));
  await address(page, "?archive=1");
});

async function leaveWarning(page) {
  const types = [];
  page.once("dialog", (dialog) => {
    types.push(dialog.type());
    return dialog.dismiss();
  });
  await item(page, "Social studio").click();
  return types;
}

test("Social studio asks before dropping a typed topic name", async (t) => {
  const { page, waitForCollection, openTopic, button } = await studio(
    t,
    collections,
  );
  await waitForCollection([one.id]);
  await openTopic(one.id);
  await button("Rename").click();
  const name = page.locator('[data-role="topic-detail"] input');
  await name.fill("A better name");
  assert.deepEqual(await leaveWarning(page), ["beforeunload"]);
  assert.equal(await name.inputValue(), "A better name");
});

test("Social studio asks while a topic change is still saving", async (t) => {
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const { page, waitForCollection, openTopic, button } = await studio(t, {
    ...collections,
    intercept: async ({ request }) => {
      if (request.method() === "GET") return false;
      await gate.promise;
      return false;
    },
  });
  await waitForCollection([one.id]);
  await openTopic(one.id);
  await button("Archive topic").click();
  await page.locator('[data-role="write-confirm"]').click();
  await page.getByText("Archiving…").waitFor();
  assert.deepEqual(await leaveWarning(page), ["beforeunload"]);
});

test("keyboard focus is never left behind the phone bar", async (t) => {
  const many = Array.from({ length: 8 }, (_, i) => post(i + 1, "Topic " + i));
  const { page, waitForCollection } = await studio(t, {
    active: many,
    width: 390,
    height: 700,
  });
  await waitForCollection(many.map((topic) => topic.id));
  await page.getByLabel("Search topics").focus();
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Tab");
    const hidden = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el.closest("main")) return false;
      const bar = document.querySelector("#studio-rail");
      return (
        el.getBoundingClientRect().bottom > bar.getBoundingClientRect().top
      );
    });
    assert.equal(hidden, false, "hidden after " + (i + 1) + " tabs");
  }
});
