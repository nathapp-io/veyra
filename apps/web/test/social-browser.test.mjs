// After bun run build, run node --test apps/web/test/social-browser.test.mjs.
// Next on loopback, API through Fastify injection, no external network.
import test from "node:test";
import assert from "node:assert/strict";
import { changeBoard } from "../../api/dist/modules/social/board.js";
import { createApp } from "../../api/dist/app-wiring.js";
import { studio, studioBase } from "./brief-browser.mjs";
delete process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_SOCIAL_OWNER_KEY;
delete process.env.VEYRA_SOCIAL_LIVE;
test("mobile social planner, calendar, manual receipt, measurement, private reply", async (t) => {
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const api = app.getHttpAdapter().getInstance();
  const { page } = await studio(t, { width: 390, height: 844 });
  await page.route("**/api/social", async (route) => {
    const req = route.request();
    const result = await api.inject({
      url: "/social",
      method: req.method(),
      ...(req.postData() ? { payload: req.postDataJSON() } : {}),
    });
    await route.fulfill({
      status: result.statusCode,
      contentType: "application/json",
      body: result.body,
    });
  });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto(studioBase() + "/social");
  await page.getByLabel("Brand name").fill("Example");
  await click("Add brand");
  for (const name of ["English", "Malay"]) {
    await page.getByLabel("Handle or Page name").fill(name);
    await click("Add account");
    await page
      .getByText("Instagram · " + name + " · English", { exact: true })
      .first()
      .waitFor();
  }
  await click("＋ New post");
  await page.getByLabel("Title").fill("Demo");
  await page.getByLabel("Starting copy").fill("First variant");
  await page.getByLabel("Instagram · English · English").check();
  await page.getByLabel("Instagram · Malay · English").check();
  await page.getByLabel("Caption for Malay").fill("Second variant");
  const malay = page.getByLabel("Instagram · Malay · English");
  const time = page.getByLabel("Time for Malay");
  const originalTime = await time.inputValue();
  await time.fill("2031-03-01T10:45");
  await malay.uncheck();
  await click("Plan");
  assert.equal(new URL(page.url()).searchParams.get("section"), "Calendar");
  await page.goBack();
  await page.getByLabel("Starting copy").waitFor();
  await click("Plan");
  await click("＋ New post");
  assert.equal(await page.getByLabel("Title").inputValue(), "Demo");
  assert.equal(
    await page.getByLabel("Starting copy").inputValue(),
    "First variant",
  );
  assert.equal(await malay.isChecked(), false);
  await page.route(
    "**/api/social",
    async (route) => {
      const variants = route.request().postDataJSON().change.variants;
      assert.equal(variants.length, 1);
      assert.equal(variants[0].text, "First variant");
      await route.fulfill({ status: 409, json: { ret: 1 } });
    },
    { times: 1 },
  );
  await click("Save drafts");
  await page.getByRole("alert").filter({ hasText: "Another tab" }).waitFor();
  assert.equal(await page.getByLabel("Title").inputValue(), "Demo");
  await malay.check();
  assert.equal(await time.inputValue(), "2031-03-01T10:45");
  assert.equal(
    await page.getByLabel("Caption for Malay").inputValue(),
    "Second variant",
  );
  const suggest = page.getByRole("button", { name: "Improve Malay" });
  const adapt = page.getByRole("button", { name: "Adapt for this account" });
  await suggest.click();
  await adapt.click();
  await page.locator("dialog textarea:focus").waitFor();
  await page.keyboard.press("Tab");
  assert.ok(await page.locator("dialog :focus").count());
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.ok(await suggest.evaluate((el) => el === document.activeElement));
  await suggest.click();
  await adapt.click();
  const prompt = await page
    .getByRole("dialog")
    .getByRole("textbox")
    .inputValue();
  assert.match(prompt, /Second variant$/);
  assert.doesNotMatch(prompt, /First variant/);
  await click("Close");
  await time.fill(originalTime);
  await click("Schedule 2 reminders");
  await page.locator(".save-result:focus").waitFor();
  assert.equal(
    await page.getByText("Discard draft", { exact: true }).count(),
    0,
  );
  await page
    .locator("p")
    .filter({ hasText: "Second variant" })
    .first()
    .waitFor();
  const first = page.locator(".box").filter({ hasText: "First variant" });
  const second = page.locator(".box").filter({ hasText: "Second variant" });
  await first.getByText("Manage post", { exact: true }).click();
  await second.getByText("Manage post").click();
  await first.getByLabel("Edited copy").fill("Private edit");
  await first.getByLabel("Change time").fill("2030-01-01T10:45");
  await first
    .getByPlaceholder("Public post URL")
    .fill("https://example.com/wrong");
  assert.equal(await first.getByText("Record manual post").isDisabled(), true);
  assert.equal(
    await first.getByLabel("Edited copy").inputValue(),
    "Private edit",
  );
  await second.getByLabel("Edited copy").fill("Saved destination");
  await second.getByText("Save as draft").click();
  await page.locator("p").filter({ hasText: "Saved destination" }).waitFor();
  assert.equal(
    await first.getByLabel("Edited copy").inputValue(),
    "Private edit",
  );
  await page.getByLabel("Status filter").selectOption("draft");
  assert.equal(await first.count(), 0);
  await click("Plan");
  await first.getByText("Manage post", { exact: true }).click();
  assert.equal(
    await first.getByLabel("Edited copy").inputValue(),
    "Private edit",
  );
  assert.equal(
    await first.getByLabel("Change time").inputValue(),
    "2030-01-01T10:45",
  );
  assert.equal(
    await first.getByPlaceholder("Public post URL").inputValue(),
    "https://example.com/wrong",
  );
  await page.locator(".day").first().waitFor();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  page.once("dialog", (d) => d.accept());
  await first.getByText("Discard post edits").click();
  await first.getByText("Record manual post").click();
  await page.locator(".social").getByRole("alert").waitFor();
  await first
    .getByPlaceholder("Public post URL")
    .fill("https://www.instagram.com/p/demo/");
  await first.getByRole("button", { name: "Record manual post" }).click();
  await page.getByText("Reported link", { exact: false }).waitFor();
  await click("Learn");
  await click("Analytics");
  await page
    .getByText(/Window ends/)
    .first()
    .waitFor();
  await page.getByText("Import historical post by URL").click();
  const history = page
    .locator("details")
    .filter({ hasText: "Import historical post by URL" });
  await history.getByPlaceholder("Title").fill("Archive");
  await history
    .getByPlaceholder("Public post URL")
    .fill("https://www.instagram.com/p/archive/");
  await history.getByLabel("Published at").fill("2025-04-02T09:00");
  await history.getByPlaceholder("Post text").fill("What changed?");
  await click("Import post");
  await page.getByLabel("Views", { exact: true }).fill("90");
  await page.getByLabel("Opening hook").selectOption("Question");
  await page.getByLabel("Post format").selectOption("Video");
  await page.getByLabel("Video completion (%)").fill("42.5");
  await page.getByLabel("Promotion").selectOption("Organic");
  await page
    .getByLabel("Interaction definition")
    .selectOption("Likes and comments");
  await page.getByLabel("Interactions", { exact: true }).fill("9");
  await click("Save");
  await page
    .getByText(/90 views/)
    .first()
    .waitFor();
  await page.getByText(/Saved permanently/).waitFor();
  await page.getByText(/42.5% completed/).waitFor();
  await page.getByLabel("Publication week").selectOption("2025-03-31");
  await page
    .getByText(/Window ends/)
    .first()
    .waitFor({ state: "detached" });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    click("Download private report"),
  ]);
  const { readFile } = await import("node:fs/promises");
  const snapshot = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.equal(snapshot.week, "2025-03-31");
  assert.equal(snapshot.rows.flatMap((r) => r.records).length, 1);
  assert.equal(snapshot.rows.flatMap((r) => r.groups)[0].median, 10);
  await click("7 days");
  await page.getByLabel("Views", { exact: true }).waitFor();
  await click("Engage");
  await page
    .getByPlaceholder("Paste a redacted comment or message")
    .fill("Question");
  await click("Log conversation");
  await page.getByLabel("Reply draft").fill("Response");
  await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith("/api/social") && r.request().method() === "POST",
    ),
    click("Save privately"),
  ]);
  await page.reload();
  await click("Engage · 1");
  assert.equal(await page.getByLabel("Reply draft").inputValue(), "Response");
});

test("operator matches an uncertain delivery and closes an unknown reply without resending", async (t) => {
  const { page } = await studio(t);
  const at = "2025-02-12T10:00:00.000Z";
  const post = {
    plan: "plan",
    account: "primary",
    at,
    text: "Caption",
    metrics: [],
    history: [],
  };
  const imported = {
    ...post,
    imported: true,
    state: "recorded",
    url: "https://instagram.com/p/verified/",
  };
  let board = {
    version: 1,
    brands: ["Example"],
    stale: [],
    durable: false,
    live: true,
    accounts: ["primary", "other"].map((id) => ({
      id,
      name: id,
      language: "English",
      brand: "Example",
      network: "instagram",
      paused: false,
    })),
    posts: [
      {
        ...post,
        id: "uncertain",
        title: "Plan",
        state: "scheduled",
        dispatch: { state: "uncertain" },
      },
      { ...imported, id: "match", title: "My post" },
      { ...imported, id: "wrong", title: "Other post", account: "other" },
    ],
    inbox: [
      {
        id: "comment",
        account: "primary",
        kind: "comment",
        text: "Question",
        reply: "Answer",
        closed: false,
        remoteId: "comment1",
        delivery: { state: "unknown", text: "Answer", at },
      },
    ],
  };
  const changes = [];
  await page.route("**/api/social**", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      const { change } = req.postDataJSON();
      changes.push(change);
      board = changeBoard(board, change);
    }
    await route.fulfill({ json: { ret: 0, data: board } });
  });
  await page.goto(studioBase() + "/social");
  await page.getByText("Manage post").click();
  const receipt = page.getByRole("combobox", { name: "Imported receipt" });
  assert.deepEqual(
    await receipt
      .locator("option")
      .evaluateAll((items) => items.map((i) => i.value)),
    ["", "match"],
  );
  assert.ok(await page.getByPlaceholder("Public post URL").isVisible());
  await receipt.selectOption("match");
  const merge = page.getByRole("button", { name: "Merge imported receipt" });
  page.once("dialog", (d) => d.dismiss());
  await merge.click();
  assert.deepEqual(changes, []);
  page.once("dialog", (d) => d.accept());
  await merge.click();
  await page.getByText("Manage post").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Engage · 1" }).click();
  const close = page.getByRole("button", { name: "Close after manual review" });
  await close.waitFor();
  assert.equal(await page.getByText("Review sending saved reply").count(), 0);
  page.once("dialog", (d) => d.accept());
  await close.click();
  await page.getByRole("button", { name: "Engage", exact: true }).waitFor();
  assert.equal(await close.count(), 0);
  assert.equal(await page.getByText("Review sending saved reply").count(), 0);
  assert.deepEqual(changes, [
    { op: "reconcile", id: "uncertain", receiptId: "match" },
    { op: "resolveReply", id: "comment" },
  ]);
});

test("refresh with another writer's changes requires a decision before saving a retained draft", async (t) => {
  const { page } = await studio(t);
  const board = {
    version: 1,
    durable: false,
    brands: ["Demo"],
    accounts: [
      {
        id: "a",
        name: "A",
        network: "facebook",
        language: "English",
        brand: "Demo",
      },
    ],
    inbox: [],
    stale: [],
    posts: [
      {
        id: "p",
        plan: "plan",
        title: "Topic",
        text: "Original",
        account: "a",
        state: "draft",
        history: [],
        metrics: [],
        at: "2026-12-30T06:00:00.000Z",
      },
    ],
  };
  const changes = [];
  await page.route("**/api/social", async (route) => {
    if (route.request().method() === "POST")
      changes.push(route.request().postDataJSON());
    await route.fulfill({ json: { ret: 0, data: board } });
  });
  await page.goto(studioBase() + "/social");
  await page.getByText("Manage post").click();
  const copy = page.getByLabel("Edited copy");
  await copy.fill("My draft");
  board.posts[0].text = "Changed elsewhere";
  board.version++;
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Refresh").click();
  await button("Keep my edits").waitFor();
  assert.equal(await copy.inputValue(), "My draft");
  assert.ok(await button("Save as draft").isDisabled());
  assert.equal(changes.length, 0);
  await button("Keep my edits").click();
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/social")),
    button("Save as draft").click(),
  ]);
  assert.equal(changes[0].version, 2);
  assert.equal(changes[0].change.text, "My draft");
  board.inbox = [
    {
      id: "m",
      account: "a",
      kind: "comment",
      text: "Hello",
      reply: "Original",
      closed: false,
    },
  ];
  board.version++;
  await button("Refresh").click();
  await button("Engage · 1").click();
  const reply = page.getByLabel("Reply draft");
  await reply.fill("Private draft");
  board.inbox[0].reply = "Saved elsewhere";
  board.inbox[0].closed = true;
  board.version++;
  await button("Refresh").click();
  await button("Load saved reply").waitFor();
  assert.equal(await reply.inputValue(), "Private draft");
  assert.ok(await button("Save privately").isDisabled());
  await button("Load saved reply").click();
  assert.equal(await reply.inputValue(), "Saved elsewhere");
  assert.ok(await page.getByRole("checkbox", { name: "Resolved" }).isChecked());
});

test("two brands, five destinations, scheduler warnings and isolated variants", async (t) => {
  const { sample } = await import("../../api/test/social-fixture.mjs");
  const { page } = await studio(t);
  let board = { ...sample(), durable: true, stale: [], posts: [], inbox: [] };
  await page.route("**/api/social/health", (route) =>
    route.fulfill({
      json: {
        ret: 0,
        data: {
          version: board.version,
          live: false,
          renewal: false,
          dispatch: { state: "disabled", failures: 0 },
          refresh: { state: "disabled", failures: 0 },
          issues: [],
          connections: [{ account: "a0", state: "expired", renewable: false }],
        },
      },
    }),
  );
  await page.route("**/api/social", async (route) => {
    const req = route.request();
    if (req.method() === "POST")
      board = changeBoard(board, req.postDataJSON().change);
    await route.fulfill({ json: { ret: 0, data: board } });
  });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto(studioBase() + "/social");
  await page.getByText("Scheduler · disabled · 1 to review").click();
  await page.getByText(/expired · Reconnect in Accounts/).waitFor();
  await click("＋ New post");
  await page.getByLabel("Title", { exact: true }).fill("Launch");
  await page.getByLabel("Starting copy").fill("Group copy");
  await click("All five");
  await page.getByLabel("Caption for Channel1").fill("Second Instagram");
  await click("Schedule 5 reminders");
  await page
    .locator("p")
    .filter({ hasText: "Second Instagram" })
    .first()
    .waitFor();
  assert.equal(board.posts.length, 5);
  assert.equal(
    board.posts.find((p) => p.account === "a1").text,
    "Second Instagram",
  );
  assert.equal(board.posts.find((p) => p.account === "a0").text, "Group copy");
  assert.ok(
    board.posts.every(
      (p) => p.account !== "a5" && p.state === "scheduled" && !p.dispatch,
    ),
  );
  await page.getByLabel("Brand filter").selectOption("Second");
  assert.equal(await page.getByText("Manage post").count(), 0);
});

test("weekly brief isolates its review, filters accounts and previews aggregate-only AI requests", async (t) => {
  const { page } = await studio(t, { width: 390, height: 844 });
  const accounts = ["a", "b"].map((id) => ({
    id,
    name: "Private-" + id,
    language: "Malay",
    brand: "Brand " + id,
    network: "instagram",
    paused: false,
  }));
  const posts = Array.from({ length: 12 }, (_, i) => {
    const review = i >= 6,
      question = i % 6 < 3;
    return {
      id: "p" + i,
      plan: "proposal",
      account: "a",
      title: "Secret variant " + i,
      text: "unreleased",
      history: [],
      state: "recorded",
      url: "https://instagram.com/p/" + i,
      at: review ? "2025-02-03T03:00:00.000Z" : "2025-01-24T03:00:00.000Z",
      metrics: [
        {
          hours: 24,
          views: 100,
          interactions: review === question ? 2 : 8,
          capturedAt: review
            ? "2025-02-04T04:00:00.000Z"
            : "2025-01-25T04:00:00.000Z",
          details: {
            hook: question ? "Question" : "Statement",
            format: "Video",
            definition: "Likes and comments",
            promotion: "Organic",
            completionPercent: question ? 45 : 61,
          },
        },
      ],
    };
  });
  const b = {
    version: 1,
    durable: false,
    brands: ["Brand a", "Brand b"],
    accounts,
    posts,
    inbox: [],
    stale: [],
    model: { provider: "fixture", modelId: "local" },
  };
  const sent = [];
  await page.route("**/api/social", (route) =>
    route.fulfill({ json: { ret: 0, data: b } }),
  );
  await page.route("**/api/social/suggest", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({
      json: { ret: 0, data: { text: "Compare paired posts." } },
    });
  });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto(studioBase() + "/social");
  await click("Learn");
  await click("Weekly brief");
  await page.getByLabel("Brief week").fill("2025-02-03");
  await page.getByText("Test a question opening").waitFor();
  await page.getByText(/completion favored/).waitFor();
  await page.getByText(/other opening had the higher median/).waitFor();
  assert.equal(await page.locator(".weekly a").count(), 2);
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await click("Preview AI brief");
  const input = page.getByRole("dialog").getByRole("textbox");
  const prompt = await input.inputValue();
  assert.doesNotMatch(
    prompt,
    /Secret|Private-|Brand a|unreleased|https|2025|reversed/,
  );
  assert.match(prompt, /trade-off/);
  assert.equal(sent.length, 0);
  await click("Send to model");
  await page.getByText("Compare paired posts.").waitFor();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].confirmed, true);
  assert.equal(sent[0].prompt, prompt);
  await click("Close");
  await click("7 days");
  await page.getByText("No eligible openings yet").waitFor();
  await click("24 hours");
  await page.getByLabel("Brand filter").selectOption("Brand b");
  await page.getByText("No eligible openings yet").waitFor();
  assert.equal(await page.getByText("Preview AI brief").count(), 0);
});

test("ideas preview model input and review five suggestions without scheduling", async (t) => {
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const api = app.getHttpAdapter().getInstance();
  const { page } = await studio(t, { width: 390, height: 844 });
  const send = async (version, change) =>
    (
      await api.inject({
        url: "/social",
        method: "POST",
        payload: { version, change },
      })
    ).json().data;
  const b = await send(0, { op: "brand", name: "Private Brand" });
  await send(b.version, {
    op: "account",
    name: "Private Handle",
    brand: "Private Brand",
    language: "English",
    network: "instagram",
  });
  const calls = [];
  await page.route("**/api/social", async (route) => {
    const req = route.request();
    const res = await api.inject({
      url: "/social",
      method: req.method(),
      ...(req.postData() ? { payload: req.postDataJSON() } : {}),
    });
    const json = res.json();
    if (json.data) json.data.model = { provider: "fixture", modelId: "local" };
    await route.fulfill({ json, status: res.statusCode });
  });
  await page.route("**/api/social/suggest", (route) => {
    calls.push(route.request().postDataJSON());
    const ideas = Array.from({ length: 5 }, (_, i) => ({
      title: "Indoor herbs " + i,
      format: "Post",
      audience: "Beginners",
      rationale: "Check seasonal costs",
      minutes: 60,
      sources: ["Primary source " + i],
    }));
    return route.fulfill({
      json: { ret: 0, data: { text: JSON.stringify(ideas) } },
    });
  });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto(studioBase() + "/social");
  await click("Plan");
  await click("Ideas");
  await page.getByLabel("Subject").fill("Basil");
  await page.getByLabel("Target audience").fill("Beginners");
  await click("Preview AI request");
  const prompt = await page.getByLabel("Idea prompt").inputValue();
  assert.doesNotMatch(prompt, /Private/);
  assert.match(prompt, /Basil/);
  assert.equal(calls.length, 0);
  await click("Send to model");
  await click("Save five for review");
  await page
    .getByRole("heading", { name: "Indoor herbs 4", exact: true })
    .waitFor();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].prompt, prompt);
  assert.equal(calls[0].confirmed, true);
  const items = page.locator(".ideas article");
  assert.equal(await items.count(), 5);
  await items.first().getByText("Edit idea").click();
  await page.getByLabel("Idea title").fill("Basil without a balcony");
  await click("Save edits");
  await page.getByText("Original suggestion").waitFor();
  page.once("dialog", (d) => d.accept());
  await items.first().getByText("Accept as draft").click();
  const link = page.getByText("Open topic to verify sources");
  await link.waitFor();
  const topics = (await api.inject("/topics")).json().data;
  assert.equal(topics.length, 1);
  assert.equal(topics[0].title, "Basil without a balcony");
  assert.equal(
    await link.getAttribute("href"),
    "/?topic=" + topics[0].id + "&section=research",
  );
  page.once("dialog", (d) => d.accept());
  await items.nth(1).getByRole("button", { name: "Reject" }).click();
  await page.getByText("rejected", { exact: true }).waitFor();
  await page.reload();
  await click("Plan");
  await click("Ideas");
  await page.getByLabel("Idea status").selectOption("edited");
  await page.getByText("Basil without a balcony", { exact: true }).waitFor();
  assert.equal(await items.count(), 1);
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.getByLabel("Subject").fill("Basil");
  await page.getByLabel("Target audience").fill("Beginners");
  await click("Generate five locally");
  await page.getByText("Getting started with Basil").waitFor();
  assert.equal(await items.count(), 10);
  assert.equal(calls.length, 1);
  assert.equal((await api.inject("/social")).json().data.posts.length, 0);
});

test("weekly evidence is optional and resets when changing the idea destination", async (t) => {
  const { page } = await studio(t);
  await page.clock.setFixedTime(new Date("2026-12-29T00:00:00Z"));
  const accounts = ["one", "two"].map((id) => ({
    id,
    name: "Private " + id,
    language: "Malay",
    network: "instagram",
    brand: "Studio",
  }));
  const posts = Array.from({ length: 6 }, (_, i) => ({
    id: String(i),
    account: "one",
    title: "Secret source",
    history: [],
    plan: "test",
    text: "Local caption",
    state: "recorded",
    at: "2026-12-10T00:00:00.000Z",
    metrics: [
      {
        hours: 24,
        views: 100,
        interactions: i < 3 ? 9 : 2,
        capturedAt: "2026-12-11T12:00:00.000Z",
        details: {
          format: "Post",
          hook: i < 3 ? "Question" : "Statement",
          definition: "Likes and comments",
          promotion: "Organic",
        },
      },
    ],
  }));
  const data = {
    version: 1,
    durable: false,
    brands: ["Studio"],
    accounts,
    posts,
    inbox: [],
    stale: [],
    model: { provider: "fixture", modelId: "local" },
  };
  await page.route("**/api/social", (route) =>
    route.fulfill({ json: { ret: 0, data } }),
  );
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto(studioBase() + "/social");
  await click("Plan");
  await click("Ideas");
  await page.getByLabel("Subject").fill("Gardening");
  await page.getByLabel("Target audience").fill("Students");
  const select = page.getByLabel("Weekly brief for AI");
  assert.equal(await select.inputValue(), "");
  await select.selectOption({ index: 1 });
  await click("Preview AI request");
  const prompt = await page.getByLabel("Idea prompt").inputValue();
  assert.match(prompt, /Try a question opening/);
  assert.doesNotMatch(prompt, /Private|Secret source/);
  await click("Cancel");
  await page.getByRole("combobox", { name: "Destination" }).selectOption("two");
  assert.equal(await select.count(), 0);
  await click("Preview AI request");
  assert.doesNotMatch(
    await page.getByLabel("Idea prompt").inputValue(),
    /Try a question opening/,
  );
});

test("mobile experiment locks a target, pairs existing reminders and records a confounder", async (t) => {
  const { reminders } =
    await import("../../api/test/social-experiment-fixture.mjs");
  const { experimentResults } =
    await import("../../api/dist/modules/social/experiments.js");
  const { page } = await studio(t, { width: 390, height: 844 });
  const now = new Date("2029-12-31T00:00:00.000Z");
  await page.clock.setFixedTime(now);
  let board = reminders();
  const original = structuredClone(board.posts);
  const changes = [];
  await page.route("**/api/social", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      const { version, change } = req.postDataJSON();
      assert.equal(version, board.version);
      changes.push(change.op);
      board = changeBoard(board, change, [], now);
    }
    await route.fulfill({
      json: {
        ret: 0,
        data: {
          ...board,
          results: experimentResults(board),
          stale: [],
          durable: false,
        },
      },
    });
  });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto(studioBase() + "/social");
  await click("Learn");
  await click("Experiments");
  await click("New experiment");
  await page.getByLabel("Experiment name").fill("Garden openings");
  await page.getByLabel("Variable").selectOption("hour");
  await page.getByLabel("Test hour (MYT)").waitFor();
  await page.getByLabel("Variable").selectOption("hook");
  await page
    .getByLabel("Primary outcome")
    .selectOption("Interactions per 100 views");
  await click("Lock plan");
  await page.getByText("Garden openings", { exact: true }).waitFor();
  await page
    .getByText(/Question · \d{1,2}:00 (am|pm)$/)
    .first()
    .waitFor();
  assert.equal(await page.getByText(/:00 MYT/).count(), 0);
  await page.getByLabel("Baseline reminder").selectOption("r0");
  await page.getByLabel("Test reminder").selectOption("r1");
  await click("Register pair");
  await page.getByText(/1 of 3 pairs assigned/).waitFor();
  await page.getByText(/Pair 1 · Review status/).click();
  await page.getByLabel("Confounder", { exact: true }).fill("Holiday traffic");
  page.once("dialog", (dialog) => dialog.accept());
  await click("Log confounder");
  await page.getByText("Inconclusive", { exact: true }).waitFor();
  assert.deepEqual(board.posts, original);
  assert.deepEqual(changes, ["startExperiment", "addCycle", "noteCycle"]);
  board = changeBoard(
    board,
    { op: "record", id: "r0", url: "https://instagram.com/p/demo" },
    [],
    new Date(board.posts[0].at),
  );
  await page.reload();
  await click("Learn");
  await click("Analytics");
  await page.getByText(/Planned · Garden openings · Pair 1 baseline/).waitFor();
  await page.reload();
  await click("Learn");
  await click("Experiments");
  await page.getByText(/Confounder noted/).click();
  await page.getByText(/Holiday traffic/).waitFor();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.getByLabel("Brand filter").selectOption("Second");
  assert.equal(await page.getByText("Garden openings").count(), 0);
});

test("mobile weekly proposal stays local, respects locks and compares weeks", async (t) => {
  const { page } = await studio(t, { width: 390, height: 844 });
  await page.clock.setFixedTime(new Date("2026-12-30T00:00:00Z"));
  const accounts = ["Garden", "Other"].map((id) => ({
    id,
    brand: id,
    network: "instagram",
    name: id,
    language: "English",
    paused: false,
  }));
  const posts = ["Mint", "Tea", "Rose", "Outside"].map((id, i) => ({
    id,
    title: id,
    text: id,
    state: "draft",
    account: i === 3 ? "Other" : "Garden",
    at: "2027-01-01T00:00:00Z",
    history: [],
    metrics: [],
  }));
  let writes = 0;
  await page.route("**/api/social", (route) => {
    if (route.request().method() !== "GET") writes++;
    return route.fulfill({
      json: {
        ret: 0,
        data: {
          version: 1,
          accounts,
          brands: ["Garden", "Other"],
          posts,
          stale: [],
          inbox: [],
          durable: false,
        },
      },
    });
  });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto(studioBase() + "/social");
  await click("Plan");
  await click("Weekly plan");
  await page.getByText(/Select one brand or account/).waitFor();
  await page.getByLabel("Account filter").selectOption("Garden");
  assert.equal(await page.getByLabel(/Outside/).count(), 0);
  for (const id of ["Mint", "Tea", "Rose"])
    await page.getByLabel(new RegExp(id + " · Instagram")).fill("2.25");
  await page.getByLabel("Remaining MYR").fill("4.50");
  await click("Generate week");
  await page.getByText(/2 proposed · MYR 4.50/).waitFor();
  await page.getByRole("button", { name: "Lock", exact: true }).first().click();
  await page
    .getByRole("button", { name: "Dismiss", exact: true })
    .last()
    .click();
  await page.getByRole("heading", { name: "Tea", exact: true }).waitFor();
  await click("Undo");
  await page.getByRole("heading", { name: "Rose", exact: true }).waitFor();
  const downloaded = page.waitForEvent("download");
  await click("Download proposal");
  const file = await downloaded;
  const { readFile } = await import("node:fs/promises");
  const output = await readFile(await file.path(), "utf8");
  assert.match(output, /Mint.*Locked/);
  assert.match(output, /Estimated MYR 4.50 of 4.50/);
  assert.doesNotMatch(output, /Tea|Outside/);
  await page.getByLabel("Remaining MYR").fill("1");
  await click("Generate week");
  await page.getByText(/locked suggestion no longer fits/).waitFor();
  await click("Unlock");
  await click("Generate week");
  await page.getByText(/0 proposed/).waitFor();
  await click("Discard preview");
  await page.getByText("Compare two completed weeks").click();
  for (const [k, w] of [
    ["Manual", "2026-12-07"],
    ["Assisted", "2026-12-14"],
  ]) {
    await page.getByLabel(k + " Monday").fill(w);
    await page.getByLabel(k + " minutes").fill(k === "Manual" ? "30" : "15");
    await page.getByLabel(k + " corrections").fill(k === "Manual" ? "1" : "2");
  }
  await click("Compare weeks");
  await page.getByText(/Minutes saved 15.*Change in corrections 1/).waitFor();
  await page.getByText(/Return to manual planning/).waitFor();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  assert.equal(writes, 0);
});

test("P1–P6 mobile demo works without any API or provider, restores simulated results and resets", async (t) => {
  const { page } = await studio(t, { width: 390, height: 844 });
  // The shared fixture opens the library first. Unload it before observing the demo.
  await page.goto("about:blank");
  const outgoing = [];
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (
      url.origin !== new URL(studioBase()).origin ||
      url.pathname.startsWith("/api/")
    ) {
      outgoing.push(url.pathname);
      return route.abort();
    }
    return route.continue();
  });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const fits = async () =>
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  await page.goto(studioBase() + "/social/demo");
  await page.getByLabel("Post text").fill("Growing herbs indoors.");
  await page.getByText("Optimize with local AI").click();
  await click("Apply opening and time");
  assert.match(await page.getByLabel("Post text").inputValue(), /\?/);
  await page.getByLabel("Instagram · Orchard").check();
  await page.getByLabel("Delivery scenario").selectOption("throttle");
  await click("Schedule simulation · 2");
  await page.getByText("scheduled", { exact: true }).first().waitFor();
  await fits();
  await click("+1 day");
  await page.getByText("published", { exact: true }).first().waitFor();
  await click("+1 day");
  await click("Comments");
  await page.getByLabel("Simulated reply").first().fill("Try mint.");
  await page
    .getByRole("button", { name: "Simulate reply", exact: true })
    .first()
    .click();
  await page.getByText("Simulated reply · Try mint.").waitFor();
  const sibling = await page.context().newPage();
  await sibling.goto(studioBase() + "/social/demo");
  await sibling.getByRole("button", { name: "Comments", exact: true }).click();
  await sibling.getByText("Simulated reply · Try mint.").waitFor();
  await page.reload();
  await click("Comments");
  await page.getByText("Simulated reply · Try mint.").waitFor();
  await click("Analytics");
  await page.getByLabel("Include sample history").uncheck();
  await page.getByText(/2 completed posts/).waitFor();
  await fits();
  await click("Accounts");
  await page.getByLabel("Demo account name").fill("My test");
  await click("Add to demo");
  await page.getByLabel("Post text").fill("Delivery failure");
  await page.getByLabel("Delivery scenario").selectOption("fail");
  await click("Simulate publishing · 1");
  await click("Retry now");
  await page
    .getByText(/Attempts 2/)
    .first()
    .waitFor();
  await click("Go live checklist");
  await page.getByLabel("Network").selectOption("tiktok");
  await page.getByText(/TikTok uses manual/).waitFor();
  page.once("dialog", (d) => d.accept());
  await click("Reset demo");
  await page.getByLabel("Post text").waitFor();
  assert.equal(await page.getByText("Delivery failure").count(), 0);
  await sibling.getByRole("button", { name: "+1 day", exact: true }).click();
  await sibling.getByText(/Demo changed in another tab/).waitFor();
  assert.equal(
    await page.evaluate(() => localStorage.getItem("veyra.social.demo.v1")),
    null,
  );
  await sibling.close();
  assert.deepEqual(outgoing, []);
});
test("P7 guided setup reviews an existing account without automatic OAuth or publication", async (t) => {
  const { page } = await studio(t, { width: 390, height: 844 });
  const methods = [];
  await page.route("**/api/social**", (route) => {
    const url = new URL(route.request().url());
    methods.push(route.request().method() + " " + url.pathname);
    return route.fulfill({
      json: {
        ret: 0,
        data: {
          brands: ["Example"],
          accounts: [
            {
              brand: "Example",
              id: "a",
              name: "Demo",
              language: "English",
              network: "tiktok",
              paused: false,
            },
          ],
          version: 1,
          posts: [],
          inbox: [],
          stale: [],
          durable: false,
        },
      },
    });
  });
  await page.goto(studioBase() + "/social?setup=1");
  await page.getByLabel("Setup destination").selectOption("a");
  await page.getByRole("button", { name: "Review requirements" }).click();
  await page.getByRole("button", { name: "Review connection options" }).click();
  await page.getByText(/Manual handoff only/).waitFor();
  await page.getByRole("button", { name: "Finish setup review" }).click();
  assert.deepEqual(methods, ["GET /api/social"]);
});

test("demo shortcuts, preview, undo and delivery filters work on small screens", async (t) => {
  const { page } = await studio(t, { width: 390, height: 844 });
  await page.goto(studioBase() + "/social/demo");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  await click("Use a sample post");
  const copy = await page.getByLabel("Post text").inputValue();
  assert.match(copy, /mint/);
  await page.getByText("Optimize with local AI").click();
  await click("Apply opening and time");
  await click("Undo AI changes");
  assert.equal(await page.getByLabel("Post text").inputValue(), copy);
  assert.equal(await button("Now").getAttribute("aria-pressed"), "true");
  await click("Select all");
  await page.getByLabel("Preview destination").selectOption("7");
  await page
    .locator(".preview-body")
    .getByText(/X · Now/)
    .waitFor();
  await click("Clear selection");
  assert.ok(await button("Simulate publishing · 0").isDisabled());
  await page.getByLabel("Facebook · Terrace").check();
  await click("Later");
  await click("Schedule simulation · 1");
  await click("Pending 1");
  await page.getByText("scheduled", { exact: true }).waitFor();
  await click("Advance one day");
  await click("Published 1");
  await page.getByText("published", { exact: true }).waitFor();
  await click("Advance one day");
  await click("View analytics →");
  await page.getByText(/1 completed post/).waitFor();
  assert.equal(
    await page.getByLabel("Include sample history").isChecked(),
    false,
  );
  for (const width of [320, 390, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await click("Publish");
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  }
});

test("workspace media to campaign, preview, calendar and weekly consent", async (t) => {
  const { page } = await studio(t, { width: 390, height: 844 });
  page.setDefaultTimeout(6500);
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const api = app.getHttpAdapter().getInstance();
  const post = async (url, payload) =>
    (await api.inject({ url, method: "POST", payload })).json().data;
  const { id: topic } = await post("/topics", {
    title: "Plants",
    format: "Video",
    style: "Color",
  });
  await post("/social", {
    version: 0,
    change: { op: "brand", name: "Garden" },
  });
  let b = await post("/social", {
    version: 1,
    change: {
      op: "account",
      brand: "Garden",
      name: "Mint",
      network: "instagram",
      language: "English",
    },
  });
  let asset;
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url()).pathname.slice(4);
    const res = await api.inject({
      url,
      method: req.method(),
      ...(req.postData() ? { payload: req.postDataJSON() } : {}),
    });
    if (url === "/social") b = res.json().data;
    if (url.startsWith("/topics/") && url.endsWith("/media"))
      asset = res.json().data?.id;
    await route.fulfill({
      status: res.statusCode,
      contentType: "application/json",
      body: res.body,
    });
  });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto(studioBase() + "/social");
  await click("Overview");
  await page.getByText("Organic performance").waitFor();
  await click("Create");
  await click("Media");
  await page.getByLabel("Media topic").selectOption(topic);
  await page.locator("input[type=file]").setInputFiles({
    name: "mint.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await page.getByLabel("Rights or license").fill("Sample");
  await page.getByLabel(/I have permission/).check();
  await click("Import into topic");
  await click("mint.png · 1 KB");
  await click("Create post with media");
  await page.getByAltText("Attached post preview").waitFor();
  await page.getByLabel("Title", { exact: true }).fill("Launch");
  await page.getByLabel("Starting copy").fill("Growing herbs");
  await page.getByLabel("Instagram · Mint · English").check();
  await page.getByLabel("Caption for Mint").fill("Growing herbs #growing");
  await click("Show preview");
  await page
    .locator(".variant.instagram")
    .getByText("Growing herbs #growing")
    .waitFor();
  await click("Improve Mint");
  await click("Suggest hashtags");
  assert.ok(
    await page.getByRole("button", { name: "Send to model" }).isDisabled(),
  );
  await click("Close");
  await click("Save drafts");
  await page
    .getByText(/Attached media/)
    .first()
    .waitFor();
  assert.deepEqual(b.posts[0].attachment, { topic, asset });
  await click("Plan");
  await click("Campaigns");
  await page.getByLabel("Campaign name").fill("Spring");
  await page.locator('[name="posts"]').check();
  await click("Update selected posts");
  await click("View campaign posts");
  await click("Plan");
  const card = page.locator(".week-day button").first();
  if (!(await card.count())) await click("Next →");
  await card.click();
  const at =
    new Date(Date.now() + 86400000 * 10).toISOString().slice(0, 10) + "T12:00";
  await page.getByLabel(/New time for/).fill(at);
  await click("Confirm move");
  await page.getByText("Confirm move").waitFor({ state: "hidden" });
  assert.equal(b.posts[0].at, at.slice(0, 10) + "T04:00:00.000Z");
  assert.equal(b.posts[0].campaign, "Spring");
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await card.dragTo(page.locator(".week-day").last());
  await click("Discard move");
  await click("Plan");
  await click("Weekly plan");
  await click("Suggest a weekly plan");
  assert.doesNotMatch(
    await page.getByLabel("AI request").inputValue(),
    /Mint|Launch|Spring/,
  );
});

test("owner campaigns batch, compare, export, measure and retry without approving live delivery", async (t) => {
  const { page } = await studio(t, { width: 360, height: 844 });
  const accounts = ["instagram", "facebook"].map((network, i) => ({
    network,
    id: "a" + i,
    brand: "Herbs",
    name: "Mint" + i,
    paused: false,
    language: "English",
  }));
  const yesterday = new Date(Date.now() - 2 * 86400000).toISOString();
  let board = {
    version: 0,
    brands: ["Herbs"],
    accounts,
    posts: [],
    inbox: [],
    stale: [],
    durable: false,
  };
  for (const a of accounts) {
    board = changeBoard(board, {
      op: "import",
      account: a.id,
      title: "Herb",
      text: "Sample",
      url: "https://" + a.network + ".com/p/sample",
      at: yesterday,
    });
    board.posts[0].campaign = "Spring";
  }
  board.posts[0].metrics = [
    {
      hours: 24,
      views: 100,
      interactions: 4,
      capturedAt: new Date().toISOString(),
      details: {
        format: "Post",
        definition: "Likes and comments",
        promotion: "Organic",
        hook: "Statement",
      },
    },
  ];
  board = changeBoard(board, {
    op: "plan",
    title: "Retry",
    campaign: "Spring",
    schedule: false,
    variants: accounts.map((a) => ({
      account: a.id,
      text: "Sample",
      at: yesterday,
    })),
  });
  for (const p of board.posts.slice(0, 2))
    Object.assign(p, { retryable: true, state: "paused" });
  const ops = [];
  await page.route("**/api/social", (route) => {
    const cmd = route.request().postDataJSON()?.change;
    if (cmd) {
      ops.push(cmd.op);
      board = changeBoard(board, cmd);
    }
    return route.fulfill({ json: { ret: 0, data: board } });
  });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const fits = async () =>
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  await page.goto(studioBase() + "/social");
  await click("Plan");
  await click("Campaigns");
  await page.getByText(/1 of 2 recorded posts measured · 1 ready/).waitFor();
  await page.getByText("Schedule multiple posts", { exact: true }).click();
  await page.getByLabel("Batch campaign").fill("Summer");
  await page.getByLabel("Bulk captions").fill("Grow mint\nHarvest mint");
  await click("Select all active");
  await page.getByText(/Grow mint · Edit variants/).click();
  await page.locator(".bulk-plan details textarea").first().fill("Fresh mint");
  await fits();
  page.once("dialog", (d) => d.accept());
  await click("Schedule batch · 4");
  await page.getByLabel("Report campaign").selectOption("Spring");
  await page.getByLabel("Compare with").selectOption("Summer");
  await page.getByText(/4 deliveries · 4 scheduled/).waitFor();
  assert.ok(board.posts.some((p) => p.text === "Fresh mint"));
  await fits();
  const file = page.waitForEvent("download");
  await click("Export campaign CSV");
  const csv = (await import("node:fs")).readFileSync(
    await (await file).path(),
    "utf8",
  );
  assert.ok(
    csv.includes('"Spring"') &&
      csv.includes('"Summer"') &&
      csv.includes('"4.00"') &&
      !csv.includes("Fresh mint"),
  );
  await page.getByLabel("Measurement window").selectOption("168");
  await page.getByText(/2 still collecting/).waitFor();
  await click("Create");
  await page.getByLabel("Status filter").selectOption("failed");
  await click("Select failures · Herbs");
  await page
    .getByLabel("Retry time · MYT")
    .fill(
      new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10) + "T15:00",
    );
  page.once("dialog", (d) => d.dismiss());
  await click("Retry selected · 2");
  assert.deepEqual(ops, ["batch"]);
  page.once("dialog", (d) => d.accept());
  await click("Retry selected · 2");
  await page.getByText("Retry failed deliveries").waitFor({ state: "hidden" });
  assert.deepEqual(ops, ["batch", "retryFailed"]);
  assert.equal(
    board.posts.filter((p) => p.state === "scheduled" && !p.dispatch).length,
    6,
  );
});

test("linked composer protects inputs until topic and approval reads finish", async (t) => {
  const { page } = await studio(t);
  const reply = (data) => ({ json: { ret: 0, data } });
  const topic = { id: "example", title: "Linked topic", format: "Post" };
  await page.route("**/api/social", (r) =>
    r.fulfill(
      reply({
        version: 1,
        brands: ["Brand"],
        stale: [],
        accounts: [],
        posts: [],
        inbox: [],
        durable: false,
      }),
    ),
  );
  const gate = Promise.withResolvers();
  await page.route("**/api/topics", async (r) => {
    await gate.promise;
    await r.fulfill(reply([topic]));
  });
  await page.route("**/outputs/Post/revisions", (r) =>
    r.fulfill(
      reply({
        history: [
          {
            revision: { id: "r1", version: 1, text: "Approved text" },
            editorial: { status: "Approved" },
          },
        ],
      }),
    ),
  );
  await page.goto(studioBase() + "/social?topic=example");
  const title = page.getByLabel("Title", { exact: true });
  const copy = page.getByLabel("Starting copy");
  await title.waitFor();
  const protectedInputs = await Promise.all([
    title.isDisabled(),
    copy.isDisabled(),
  ]);
  gate.resolve();
  await page.getByText("Approved Post r1", { exact: true }).waitFor();
  assert.deepEqual(protectedInputs, [true, true]);
  assert.equal(await title.inputValue(), topic.title);
  assert.equal(await copy.inputValue(), "Approved text");
  await copy.fill("Edited copy");
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "Resume unfinished post" }).click();
  assert.equal(await copy.inputValue(), "Edited copy");
});

test("Brand changes, replacement history and delayed saves keep the current workspace", async (t) => {
  const { page } = await studio(t, { width: 320, height: 844 });
  const brands = ["Field Notes", "Other Studio"];
  const accounts = brands.map((brand, i) => ({
    id: "a" + i,
    brand,
    network: "instagram",
    name: i ? "West" : "North",
    language: "English",
    paused: false,
  }));
  let board = {
    version: 0,
    brands,
    accounts,
    posts: [],
    inbox: [],
    stale: [],
    durable: false,
  };
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  await page.route("**/api/social", async (route) => {
    const cmd = route.request().postDataJSON()?.change;
    if (cmd) {
      if (cmd.op === "plan") {
        started.resolve();
        await gate.promise;
      }
      board = changeBoard(board, cmd);
    }
    await route.fulfill({ json: { ret: 0, data: board } });
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(studioBase() + "/social");
  const more = button("Settings");
  await more.waitFor();
  assert.ok(
    await more.evaluate(
      (el) =>
        el.getBoundingClientRect().right <= innerWidth &&
        el.parentElement.scrollWidth <= el.parentElement.clientWidth,
    ),
  );
  await button("Learn").press("Enter");
  await button("Weekly brief").press("Enter");
  await page
    .getByRole("heading", { level: 2, name: "Weekly brief", exact: true })
    .first()
    .waitFor();
  assert.ok(
    await button("Weekly brief").evaluate(
      (el) => el === document.activeElement,
    ),
  );
  await button("＋ New post").click();
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("North campaign");
  await page.getByLabel(/Instagram · North/).check();
  await button("Plan").click();
  await page.getByLabel("Brand filter").selectOption(brands[1]);
  const messages = [];
  page.once("dialog", (d) => {
    messages.push(d.message());
    return d.dismiss();
  });
  await button("＋ New post").click();
  assert.match(messages[0], /Field Notes.*Other Studio/);
  await button("Resume unfinished post · Field Notes").waitFor();
  await page.getByLabel("Brand filter").selectOption("");
  await page.getByLabel("Account filter").selectOption("a1");
  page.once("dialog", (d) => {
    messages.push(d.message());
    return d.dismiss();
  });
  await button("＋ New post").click();
  assert.match(messages[1], /Field Notes.*Other Studio.*West/);
  page.once("dialog", (d) => d.accept());
  await button("＋ New post").click();
  assert.equal(await title.inputValue(), "");
  assert.equal(await page.getByLabel(/Instagram · North/).count(), 0);
  await title.fill("West campaign");
  await page.getByLabel("Starting copy").fill("West copy");
  await page.getByLabel(/Instagram · West/).check();
  await page.goBack();
  await page.goBack();
  await page.getByText(/That draft is no longer available/).waitFor();
  await button("Resume unfinished post · Other Studio").click();
  assert.equal(await title.inputValue(), "West campaign");
  await button("Save drafts").click();
  await started.promise;
  await button("Plan").click();
  gate.resolve();
  await page.getByText(/1 draft saved/).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("section"), "Calendar");
  assert.equal(board.posts[0].account, "a1");
  await button("Create").click();
  await page.getByLabel("Select West campaign West").check();
  await page.getByText("Manage post").click();
  await page.getByLabel("Edited copy").fill("Do not schedule");
  assert.equal(await button("Schedule reminders").isDisabled(), true);
  assert.equal(await button("Cancel reminders").isDisabled(), true);
  page.once("dialog", (d) => d.accept());
  await button("Discard post edits").click();
  assert.equal(await page.getByLabel("Edited copy").inputValue(), "West copy");
  await button("Schedule reminders").click();
  await page.getByText(/reminders? scheduled · Nothing published/).waitFor();
  assert.equal(await page.getByText(/No reminders scheduled/).count(), 0);
});
