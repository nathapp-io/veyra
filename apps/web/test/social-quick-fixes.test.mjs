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
  await page.getByRole("button", { name: "Calendar", exact: true }).click();
  await page
    .getByRole("heading", { name: "Wed 2 Apr 2025", exact: true })
    .waitFor();
  assert.equal(await page.getByText(/Week of/).count(), 0);
});
