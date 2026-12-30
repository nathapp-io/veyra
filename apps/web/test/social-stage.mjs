// Explicit smoke run against the synthetic Social Studio stage only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const owner = readFileSync(join(process.argv[2], "owner.key"), "utf8");
const origin = "http://127.0.0.1:51847";
const endpoint = origin + "/api/social";
function call(path = "", body) {
  return fetch(endpoint + path, {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + owner,
      "Content-Type": "application/json",
    },
    body: body && JSON.stringify(body),
  });
}
assert.equal((await fetch(endpoint, { redirect: "error" })).status, 401);
const { data: b } = await (await call()).json();
assert.ok(b?.durable && !b.live && !b.model);
const { data: h } = await (await call("/health")).json();
assert.ok(
  !h.live &&
    !h.renewal &&
    h.dispatch.state === "disabled" &&
    h.refresh.state === "disabled",
);
assert.ok(h.connections.every((c) => c.state === "missing"));
const sample = b.accounts.filter((a) => a.brand === "Sample Garden");
for (const network of ["instagram", "facebook", "x", "tiktok"])
  assert.equal(sample.filter((a) => a.network === network).length, 2);
const account = sample.find((a) => a.network === "instagram");
const body = { account: account.id, version: b.version, confirmed: true };
assert.equal(
  (await call("/dispatch", { ...body, id: "nonexistent" })).status,
  503,
);
assert.equal(
  (await (await call("/sync", { ...body, op: "sync" })).json()).ret,
  -422,
);
assert.equal(
  (await (await call("/grants", { account: account.id, op: "start" })).json())
    .ret,
  -422,
);
const browser = await chromium.launch().catch((e) => {
  if (!e.message.includes("Executable doesn't exist")) throw e;
  return chromium.launch({ channel: "chrome" });
});
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(10000);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto(origin + "/social");
  await page.getByLabel("Owner key").fill(owner);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("Retry");
  await page.getByText("Organic performance", { exact: true }).waitFor();
  await click("Calendar");
  assert.equal(await page.locator("[data-day]").count(), 7);
  await click("Overview");
  await page.getByText(/Scheduler · disabled/).waitFor();
  await page.getByLabel("Account filter").selectOption(account.id);
  await click("Weekly plan");
  await page.getByLabel("Remaining MYR").fill("30");
  for (const title of ["Watering herbs", "Growing mint", "Saving seeds"])
    await page.getByLabel(new RegExp(title + " · Instagram")).fill("12.50");
  await click("Generate week");
  await page.getByText(/2 proposed · MYR 25.00/).waitFor();
  await page.getByRole("button", { name: "Lock", exact: true }).first().click();
  await page
    .getByRole("button", { name: "Dismiss", exact: true })
    .last()
    .click();
  await click("Undo");
  await page.getByRole("button", { name: "Unlock", exact: true }).waitFor();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  const kitchen = b.accounts.find((a) => a.name === "sample-kitchen");
  await page.getByLabel("Account filter").selectOption(kitchen.id);
  await page.getByText("Compare two completed weeks").click();
  await page.getByLabel("Comparison format").selectOption("Video");
  for (const [method, week, minutes] of [
    ["Manual", "2026-12-07", "30"],
    ["Assisted", "2026-12-14", "15"],
  ]) {
    await page.getByLabel(method + " Monday").fill(week);
    await page.getByLabel(method + " minutes").fill(minutes);
    await page.getByLabel(method + " corrections").fill("1");
  }
  await click("Compare weeks");
  const report = await page.getByRole("status").innerText();
  assert.match(report, /Minutes saved 15/);
  assert.match(report, /30.00 → 20.00/);
  assert.match(report, /65.00 → 55.00/);
  assert.match(report, /Return to manual planning/);
  console.log(
    "PASS · synthetic time savings and cheaper interactions did not suppress retention warning.",
  );
  await click("Accounts");
  await click("Guided setup");
  await page.getByLabel("Setup destination").selectOption(kitchen.id);
  await click("Review requirements");
  await click("Review connection options");
  await page
    .getByText(/Connections are disabled on this synthetic stage/)
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Prepare login" }).count(),
    0,
  );
  await page.goto(origin + "/social/demo");
  await page.getByLabel("Post text").fill("Synthetic demonstration");
  await click("Simulate publishing · 1");
  await click("+7 days");
  await click("Analytics");
  await page.getByLabel("Include sample history").uncheck();
  await page.getByLabel("Analytics window").selectOption("168");
  await page.getByText(/1 completed post/).waitFor();
  console.log(
    "PASS · guided setup blocks provider access and the isolated demo completes a seven-day window.",
  );
  assert.equal((await (await call()).json()).data.version, b.version);
  console.log(
    "PASS · PostgreSQL, owner gate, disabled provider operations, 8 destinations, mobile plan and unchanged board.",
  );
} finally {
  await browser.close();
}
