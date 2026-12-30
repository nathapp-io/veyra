// After bun run build, run node --test apps/web/test/social-browser.mjs.
// Next on loopback, API through Fastify injection, no external network.
import test from "node:test";
import assert from "node:assert/strict";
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
  await page.getByLabel("Copy for Malay").fill("Second variant");
  await click("Schedule 2 reminders");
  await page
    .locator("p")
    .filter({ hasText: "Second variant" })
    .first()
    .waitFor();
  await click("Calendar");
  await page.locator(".day").first().waitFor();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.getByText("Manage post").first().click();
  await page
    .getByPlaceholder("Public post URL")
    .first()
    .fill("https://www.instagram.com/p/demo/");
  await page
    .getByRole("button", { name: "Record manual post" })
    .first()
    .click();
  await page.getByText("Reported link", { exact: false }).waitFor();
  await click("Analytics");
  await page.getByLabel("Views").fill("90");
  await page.getByLabel("Interactions").fill("9");
  await click("Save");
  await page.getByText(/90 views/).waitFor();
  await click("Inbox · 0");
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
  await click("Inbox · 1");
  assert.equal(await page.getByLabel("Reply draft").inputValue(), "Response");
});
