// After bun run build. Synthetic data only, no API, model or external network.
import test from "node:test";
import assert from "node:assert/strict";
import { changeBoard } from "../../api/dist/modules/social/board.js";
import { studio, studioBase } from "./brief-browser.mjs";

const account = (id, name, network, language) => ({
  id,
  name,
  network,
  language,
  brand: "Herbs",
  paused: false,
});
const start = (changes = {}) => ({
  version: 1,
  brands: ["Herbs"],
  accounts: [
    account("a", "Mint", "instagram", "Malay"),
    account("b", "Basil", "x", "Tamil"),
  ],
  posts: [],
  inbox: [],
  stale: [],
  durable: false,
  live: false,
  ...changes,
});
async function open(t, { path = "/social", answers = [], ...options } = {}) {
  const h = await studio(t, { width: options.width ?? 1440, height: 900 });
  const { page } = h;
  const state = { board: options.board ?? start(), changes: [], prompts: [] };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/social/suggest") {
      state.prompts.push(request.postDataJSON().prompt);
      return route.fulfill({
        json: { ret: 0, data: { text: answers.shift() ?? "" } },
      });
    }
    if (url.pathname === "/api/social") {
      if (request.method() === "POST") {
        const { version, change } = request.postDataJSON();
        if (options.conflict) return route.fulfill({ status: 409, json: {} });
        assert.equal(version, state.board.version);
        state.changes.push(change);
        state.board = changeBoard(state.board, change);
      }
      return route.fulfill({ json: { ret: 0, data: state.board } });
    }
    return route.fulfill({ json: { ret: 0, data: [] } });
  });
  await page.goto(studioBase() + path);
  await page.getByRole("button", { name: "＋ New post" }).waitFor();
  return { ...h, state };
}

test("a new account chooses from the three languages", async (t) => {
  const { page, state } = await open(t, { path: "/social?section=Accounts" });
  const language = page.getByLabel("Language", { exact: true });
  assert.deepEqual(await language.locator("option").allTextContents(), [
    "English",
    "Malay",
    "Chinese (Simplified)",
  ]);
  await page.getByLabel("Handle or Page name").fill("Sage");
  await language.selectOption("Chinese (Simplified)");
  await page.getByRole("button", { name: "Add account" }).click();
  await page.getByLabel("Language for Sage").waitFor();
  assert.equal(state.board.accounts[2].language, "Chinese (Simplified)");
});

test("an account's language can be corrected and an unlisted one is kept", async (t) => {
  const { page, state } = await open(t, { path: "/social?section=Accounts" });
  const basil = page.getByLabel("Language for Basil");
  assert.equal(await basil.inputValue(), "Tamil");
  assert.deepEqual(await basil.locator("option").allTextContents(), [
    "Tamil",
    "English",
    "Malay",
    "Chinese (Simplified)",
  ]);
  await page.getByLabel("Language for Mint").selectOption("English");
  await page.getByText("Instagram · Mint · English").waitFor();
  assert.deepEqual(state.changes, [
    { op: "language", id: "a", language: "English" },
  ]);
  assert.equal(await basil.inputValue(), "Tamil");
});

/** Change Mint's language by keyboard and stop while the save is held. */
async function heldLanguageChange(t) {
  const { page } = await open(t, { path: "/social?section=Accounts" });
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route("**/api/social", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.fallback();
  });
  const mint = page.getByLabel("Language for Mint");
  await mint.focus();
  await mint.selectOption("English");
  // The page is disabled while it saves, which is what drops the focus.
  await page.waitForFunction(() => document.activeElement === document.body);
  return { page, mint, release };
}

test("changing a language by keyboard keeps the focus on it", async (t) => {
  const { page, release } = await heldLanguageChange(t);
  release();
  await page.getByText("Instagram · Mint · English").waitFor();
  await page.waitForFunction(() =>
    document.activeElement.ariaLabel?.startsWith("Language for Mint"),
  );
});

test("a press on plain text while saving keeps the focus away", async (t) => {
  const { page, mint, release } = await heldLanguageChange(t);
  await page.getByRole("heading", { name: "Social studio", level: 1 }).click();
  release();
  await page.getByText("Instagram · Mint · English").waitFor();
  assert.equal(await mint.isEnabled(), true);
  assert.equal(
    await page.evaluate(() => document.activeElement === document.body),
    true,
  );
});

test("a refused language change shows the saved language again", async (t) => {
  const { page } = await open(t, {
    path: "/social?section=Accounts",
    conflict: true,
  });
  const mint = page.getByLabel("Language for Mint");
  await mint.selectOption("English");
  await page.getByRole("alert").filter({ hasText: "Another tab" }).waitFor();
  assert.equal(await mint.inputValue(), "Malay");
});

const composing = {
  board: start({ durable: false, model: { provider: "test", modelId: "one" } }),
};
async function compose(t, options = {}) {
  const h = await open(t, { ...composing, ...options });
  const { page } = h;
  await page.getByRole("button", { name: "＋ New post" }).click();
  await page.getByLabel("Title", { exact: true }).fill("Mint tea");
  await page.getByLabel("Starting copy").fill("Grow mint at home.");
  await page.getByLabel("Instagram · Mint · Malay").check();
  await page.getByLabel("X · Basil · Tamil").check();
  const card = (name) =>
    page.getByRole("group", { name: "Post for " + name + " on" });
  return {
    ...h,
    card,
    caption: (name) => page.getByLabel("Caption for " + name),
    async improve(name, choice) {
      await page.getByRole("button", { name: "Improve " + name }).click();
      await page.getByRole("button", { name: choice, exact: true }).click();
      await page.getByRole("dialog").waitFor();
    },
  };
}
const top = async (locator) => (await locator.boundingBox()).y;

test("a card puts the text first and keeps Reset in its menu", async (t) => {
  const { page, card, caption } = await compose(t);
  const mint = card("Mint");
  await mint.getByText("Malay", { exact: true }).waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Reset to starting values" })
      .count(),
    0,
  );
  const y = await Promise.all([
    top(caption("Mint")),
    top(page.getByLabel("Time for Mint")),
    top(page.getByRole("button", { name: "Improve Mint" })),
  ]);
  assert.ok(y[0] < y[1] && y[1] <= y[2]);
  await caption("Mint").fill("Changed words");
  const replies = [false, true];
  page.on("dialog", (d) => (replies.shift() ? d.accept() : d.dismiss()));
  for (const expected of ["Changed words", "Grow mint at home."]) {
    await page.getByRole("button", { name: "More for Mint" }).click();
    await page
      .getByRole("button", { name: "Reset to starting values" })
      .click();
    assert.equal(await caption("Mint").inputValue(), expected);
  }
});

test("the preview sits beside the text and follows it", async (t) => {
  const { card, caption } = await compose(t);
  const preview = card("Mint").locator(".variant");
  const [text, shown] = await Promise.all([
    caption("Mint").boundingBox(),
    preview.boundingBox(),
  ]);
  assert.ok(shown.x >= text.x + text.width);
  await caption("Mint").fill("Fresh mint, every week.");
  await preview.getByText("Fresh mint, every week.").waitFor();
  assert.equal(
    await card("Basil").locator(".variant").getByText("Fresh mint").count(),
    0,
  );
});

test("a phone folds the preview until it is asked for", async (t) => {
  const { page, card } = await compose(t, { width: 390 });
  const preview = card("Mint").locator(".variant");
  assert.equal(await preview.isVisible(), false);
  const toggle = card("Mint").getByRole("button", { name: "Show preview" });
  await toggle.click();
  await preview.getByText("Grow mint at home.").waitFor();
  await card("Mint").getByRole("button", { name: "Hide preview" }).click();
  await preview.waitFor({ state: "hidden" });
  assert.equal(
    await page.getByRole("button", { name: "Show preview" }).count(),
    2,
  );
});

test("menus work by keyboard and never leave the composer", async (t) => {
  const { page, caption } = await compose(t);
  const button = page.getByRole("button", { name: "Improve Mint" });
  const item = page.getByRole("button", { name: "Suggest hashtags" });
  await button.focus();
  await page.keyboard.press("Enter");
  await item.waitFor();
  assert.equal(await button.getAttribute("aria-expanded"), "true");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await item.waitFor({ state: "hidden" });
  assert.ok(await button.evaluate((el) => el === document.activeElement));
  assert.equal(await caption("Mint").isVisible(), true);
  await button.click();
  await item.waitFor();
  await caption("Basil").focus();
  await item.waitFor({ state: "hidden" });
  // Closing the review returns to the menu's own button.
  await button.click();
  await item.click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.ok(await button.evaluate((el) => el === document.activeElement));
});

test("Improve asks for the account's own text and language and sends nothing", async (t) => {
  const { page, caption, improve, state } = await compose(t);
  await caption("Mint").fill("Mint copy");
  await improve("Mint", "Adapt for this account");
  const request = page.getByLabel("AI request");
  assert.match(await request.inputValue(), /Instagram in Malay.*\nMint copy$/s);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await improve("Basil", "Suggest hashtags");
  assert.match(
    await request.inputValue(),
    /X in Tamil.*\nGrow mint at home\.$/s,
  );
  assert.deepEqual(state.prompts, []);
});

test("a corrected language reaches an open draft", async (t) => {
  const { page, card, caption } = await compose(t);
  await caption("Mint").fill("Keep these words");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Language for Mint").selectOption("English");
  await page.getByText("Instagram · Mint · English").first().waitFor();
  await page.getByRole("button", { name: /^Resume unfinished/ }).click();
  await card("Mint").getByText("English", { exact: true }).waitFor();
  assert.equal(await caption("Mint").inputValue(), "Keep these words");
});

for (const width of [320, 390, 1000, 1440])
  test("the account cards fit at " + width + " px", async (t) => {
    const { page, card } = await compose(t, { width });
    await page.getByRole("button", { name: "Improve Basil" }).click();
    await page.getByRole("button", { name: "Suggest hashtags" }).waitFor();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const heights = await card("Mint")
      .getByRole("button")
      .evaluateAll((all) => all.map((el) => el.offsetHeight));
    assert.ok(
      heights.every((h) => h >= 44),
      String(heights),
    );
  });

const send = async (page) =>
  page.getByRole("button", { name: "Send to model" }).click();
const useThis = (page) =>
  page.getByRole("button", { name: "Use this", exact: true });

test("Use this replaces only that account's caption and saves nothing", async (t) => {
  const { page, caption, improve, state } = await compose(t, {
    answers: ["  Tanam pudina di rumah.\n"],
  });
  const time = await page.getByLabel("Time for Mint").inputValue();
  await improve("Mint", "Adapt for this account");
  await send(page);
  await page.getByText("Caption after this change").waitFor();
  assert.equal(await caption("Mint").inputValue(), "Grow mint at home.");
  await useThis(page).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(await caption("Mint").inputValue(), "Tanam pudina di rumah.");
  await page.waitForFunction(() => document.activeElement?.name === "a");
  assert.equal(await caption("Basil").inputValue(), "Grow mint at home.");
  assert.equal(await page.getByLabel("Time for Mint").inputValue(), time);
  assert.equal(
    await page.getByLabel("Starting copy").inputValue(),
    "Grow mint at home.",
  );
  assert.deepEqual(state.changes, []);
  assert.equal(state.prompts.length, 1);
});

test("hashtags are added at the end without repeating any", async (t) => {
  const { page, caption, improve } = await compose(t, {
    answers: ["Try #Mint, #herbs and #TehPudina!", "#mint #HERBS"],
  });
  await caption("Mint").fill("Grow mint. #mint");
  await improve("Mint", "Suggest hashtags");
  await send(page);
  await useThis(page).click();
  assert.equal(
    await caption("Mint").inputValue(),
    "Grow mint. #mint\n\n#herbs #TehPudina",
  );
  await improve("Mint", "Suggest hashtags");
  await send(page);
  await page.getByText("This answer has no new hashtags.").waitFor();
  assert.equal(await useThis(page).count(), 0);
  await page.getByRole("button", { name: "Copy suggestion" }).waitFor();
});

test("other sections still offer only a copy", async (t) => {
  const { page } = await open(t, {
    ...composing,
    path: "/social?section=Weekly%20plan",
    answers: ["Monday: mint"],
  });
  await page.getByRole("button", { name: "Suggest a weekly plan" }).click();
  await send(page);
  await page.getByRole("button", { name: "Copy suggestion" }).waitFor();
  assert.equal(await useThis(page).count(), 0);
});

// Safari does not focus a button that is clicked or tapped, so a menu must not
// depend on focus. A scripted click opens it the same way: without any focus.
test("a menu opened without focus still closes by Escape and outside", async (t) => {
  const { page, card } = await compose(t);
  const items = page.locator(".menu-items");
  const openIt = async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await page
      .getByRole("button", { name: "Improve Mint" })
      .evaluate((el) => el.click());
    await items.waitFor();
  };
  await openIt();
  await page.keyboard.press("Escape");
  await items.waitFor({ state: "detached" });
  await openIt();
  await card("Basil").getByRole("heading").first().click();
  await items.waitFor({ state: "detached" });
  await openIt();
  await page.getByRole("button", { name: "More for Basil" }).click();
  await page
    .getByRole("button", { name: "Reset to starting values" })
    .waitFor();
  assert.equal(await items.count(), 1);
});

for (const width of [320, 340, 360, 390, 430, 761, 905, 1000])
  test("open menus stay on screen at " + width + " px", async (t) => {
    const { page } = await compose(t, { width });
    for (const name of ["Improve Mint", "More for Mint", "Improve Basil"]) {
      await page.getByRole("button", { name }).click();
      const inside = await page.locator(".menu-items").evaluate((el) => {
        const box = el.getBoundingClientRect();
        // The middle of every item must be the item, not a bar or a rail.
        const reachable = [...el.children].every((item) => {
          const r = item.getBoundingClientRect();
          return [r.left + 8, r.right - 8].every((x) =>
            item.contains(document.elementFromPoint(x, r.top + r.height / 2)),
          );
        });
        return (
          scrollX === 0 && box.left >= 0 && box.right <= innerWidth && reachable
        );
      });
      assert.ok(inside, name);
      await page.keyboard.press("Escape");
    }
  });

test("an old answer cannot be used while a new one is on its way", async (t) => {
  const { page, improve } = await compose(t, { answers: ["First", "Second"] });
  await improve("Mint", "Adapt for this account");
  await send(page);
  await useThis(page).waitFor();
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route("**/api/social/suggest", async (route) => {
    await gate.promise;
    await route.fallback();
  });
  await send(page);
  await page.waitForFunction(() =>
    [...document.querySelectorAll("dialog button")]
      .filter((el) => el.textContent === "Use this")
      .every((el) => el.disabled),
  );
  gate.resolve();
  await page.locator(".improved").getByText("Second").waitFor();
});

test("one handle on two networks stays distinguishable", async (t) => {
  const { page } = await open(t, {
    board: start({
      accounts: [
        account("a", "Mint", "instagram", "Malay"),
        account("b", "Mint", "x", "English"),
      ],
    }),
  });
  await page.getByRole("button", { name: "＋ New post" }).click();
  for (const name of ["Instagram · Mint · Malay", "X · Mint · English"])
    await page.getByLabel(name).check();
  for (const network of ["Instagram", "X"])
    await page
      .getByRole("group", { name: "Post for Mint on " + network, exact: true })
      .waitFor();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  for (const network of ["Instagram", "X"])
    await page
      .getByLabel("Language for Mint on " + network, { exact: true })
      .waitFor();
});
