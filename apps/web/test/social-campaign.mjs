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
  for (const [i, text] of copy.entries()) {
    await page.getByLabel("Post text").fill(text);
    await click("Later");
    await page
      .getByLabel("Schedule in MYT")
      .fill("2027-01-" + String(4 + i).padStart(2, "0") + "T10:00");
    await page
      .getByLabel("Delivery scenario")
      .selectOption(i === 2 ? "throttle" : i === 4 ? "fail" : "normal");
    await click("Schedule simulation · 8");
    await button("Pending " + (i + 1) * 8).waitFor();
  }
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
      for (let j = 0; j < 8; j++) await button("Retry now").first().click();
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
  await click("+7 days");
  await report("168h");
  await page.setViewportSize({ width: 1280, height: 900 });
  for (let id = 1; id <= 8; id++) {
    await page.getByLabel("Analytics account").selectOption(String(id));
    await page.getByText(/7 completed posts/).waitFor();
  }
  await fits();
  assert.deepEqual(blocked, []);
  console.log("Verified eight accounts and no API or external traffic.");
} finally {
  await browser.close();
}
