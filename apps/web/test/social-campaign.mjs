// Run only against the local, synthetic Social Studio stage.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:51847";
const browser = await chromium.launch().catch((e) => {
  if (!e.message.includes("Executable doesn't exist")) throw e;
  return chromium.launch({ channel: "chrome" });
});
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(5000);
  const blocked = [];
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && !url.pathname.startsWith("/api/"))
      return route.continue();
    blocked.push(url.pathname);
    return route.abort();
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const fits = async () =>
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  await page.goto(origin + "/social/demo");
  const copy = [
    "Which herb would you grow on a windowsill? Our seven-day garden starts with mint.",
    "Day 2 · Look for a bright spot. Where does your morning light fall?",
    "Day 3 · Give mint its own container. Show us your smallest pot.",
    "Day 4 · Check the soil before watering. Is the surface still damp?",
    "Day 5 · Turn the pot and compare both sides. Which side has more leaves?",
    "Day 6 · Sketch one new leaf. What changed since Monday?",
    "Day 7 · From pot to notebook. Which garden habit will you keep?",
  ];
  await click("Select all");
  await page.getByLabel("Campaign name").fill("Mint week");
  await page.getByText("Schedule multiple posts", { exact: true }).click();
  await page.getByLabel("Bulk captions").fill(copy.join("\n"));
  await click("Accounts");
  await click("Publish");
  await page.getByText("Schedule multiple posts", { exact: true }).click();
  assert.equal(
    await page.getByLabel("Bulk captions").inputValue(),
    copy.join("\n"),
  );
  await page.getByLabel("Scenario for caption 3").selectOption("throttle");
  await page.getByLabel("Scenario for caption 5").selectOption("fail");
  await fits();
  page.once("dialog", (d) => d.accept());
  await click("Schedule batch · 56");
  await button("Pending 56").waitFor();
  await fits();
  await page.reload();
  await button("Pending 56").waitFor();
  await click("+1 hour");
  for (let i = 0; i < 7; i++) {
    if (i) await click("+1 day");
    if (i === 2) {
      await button("Published 16").waitFor();
      await click("+1 hour");
    }
    if (i === 4) {
      await button("Failed 8").waitFor();
      await click("Failed 8");
      await click("Select latest failures");
      page.once("dialog", (d) => d.dismiss());
      await click("Retry selected · 8");
      await button("Failed 8").waitFor();
      page.once("dialog", (d) => d.accept());
      await click("Retry selected · 8");
      await button("Failed 0").waitFor();
      await click("All 56");
    }
    await button("Published " + (i + 1) * 8).waitFor();
    console.log("Day", i + 1, "published", (i + 1) * 8);
  }
  await click("Comments");
  await page
    .getByLabel("Simulated reply")
    .first()
    .fill("Thanks for joining our mint week.");
  await button("Simulate reply").first().click();
  await page
    .getByText("Simulated reply · Thanks for joining our mint week.")
    .waitFor();
  await click("Analytics");
  await page.getByLabel("Include sample history").uncheck();
  await page.getByText(/48 completed posts/).waitFor();
  await click("+1 day");
  async function report(label) {
    await page.getByText(/56 completed posts/).waitFor();
    const rows = await page.locator(".demo-bar").allInnerTexts();
    assert.equal(rows.length, 4);
    for (const row of rows) assert.match(row, /14 posts/);
    console.log(label, await page.locator(".demo-numbers").innerText(), rows);
    await fits();
  }
  await report("24h");
  await page.getByLabel("Analytics window").selectOption("168");
  await page.getByText(/8 completed posts/).waitFor();
  await page.getByText(/48 awaiting data/).waitFor();
  await click("+7 days");
  await report("168h");
  await page.getByLabel("Report campaign").selectOption("Mint week");
  await page.getByText(/56 of 56 published posts measured/).waitFor();
  await fits();
  await page.setViewportSize({ width: 1280, height: 900 });
  for (let id = 1; id <= 8; id++) {
    await page.getByLabel("Analytics account").selectOption(String(id));
    await page.getByText(/7 completed posts/).waitFor();
  }
  await fits();
  await click("Publish");
  await click("Select all");
  await page.getByLabel("Campaign name").fill('=Trial, "B"');
  await page.getByLabel("Post text").fill("Fresh basil");
  await click("Simulate publishing · 8");
  await button("Published 8").waitFor();
  await click("View analytics →");
  assert.equal(
    await page.getByLabel("Report campaign").inputValue(),
    '=Trial, "B"',
  );
  await click("Publish");
  await click("+1 day");
  await click("Analytics");
  await page.getByLabel("Report campaign").selectOption("Mint week");
  await page.getByLabel("Compare with").selectOption('=Trial, "B"');
  await page.getByText(/8 deliveries · 8 measured/).waitFor();
  const download = page.waitForEvent("download");
  await click("Export campaign CSV");
  const file = await download;
  assert.equal(file.suggestedFilename(), "veyra-demo-24h.csv");
  const csv = (await import("node:fs")).readFileSync(await file.path(), "utf8");
  assert.equal(csv.split("\r\n").length, 11);
  assert.ok(csv.includes('"39895"'));
  assert.ok(csv.includes(`"'=Trial, ""B"""`));
  await page.getByLabel("Analytics account").selectOption("1");
  await page.getByText(/1 delivery · 1 measured/).waitFor();
  await page.getByLabel("Analytics window").selectOption("168");
  const second = page.waitForEvent("download");
  await click("Export campaign CSV");
  const scoped = await second;
  assert.equal(scoped.suggestedFilename(), "veyra-demo-168h.csv");
  const filtered = (await import("node:fs")).readFileSync(
    await scoped.path(),
    "utf8",
  );
  assert.equal(filtered.split("\r\n").length, 5);
  assert.ok(filtered.includes('"168","Terrace","Instagram","7"'));
  assert.ok(!filtered.includes("TikTok"));
  await page.setViewportSize({ width: 320, height: 800 });
  await fits();
  assert.deepEqual(blocked, []);
  console.log("Verified eight accounts and no API or external traffic.");
} finally {
  await browser.close();
}
