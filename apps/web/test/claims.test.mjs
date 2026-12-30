import test from "node:test";
import assert from "node:assert/strict";
import { studio } from "./research-browser.mjs";

for (const width of [360, 1280]) {
  test("Link evidence and review a claim at " + width, async (t) => {
    const { page, open, button, writes, state, control } = await studio(
      t,
      width,
    );
    state.sources.push({ id: "s0", kind: "citation", value: "Other" });
    await open();
    const value = "https://example.org/" + "z".repeat(500);
    await page.getByLabel("Source URL").fill(value);
    await button("Add source").click();
    await page.getByText(value, { exact: true }).first().waitFor();
    const input = page.getByLabel("Claim text");
    const text = "a".repeat(1000);
    await input.fill(text + " ");
    assert(await button("Add claim").isDisabled());
    await input.fill(text);
    await button("Add claim").press("Enter");
    const group = (name) =>
      page.getByRole("region", { name, exact: true }).locator("article");
    await group("Open").waitFor();
    assert.deepEqual(writes[1], [
      "POST",
      "/api/topics/1/claims",
      { sourceId: "s1", text },
    ]);
    assert((await group("Open").innerText()).includes(value));
    const status = page.locator("article select");
    for (const [key, name] of [
      ["v", "Verified"],
      ["o", "Open"],
      ["d", "Disputed"],
    ]) {
      await status.press(key);
      await group(name).waitFor();
      assert.deepEqual(writes.at(-1), [
        "PATCH",
        "/api/topics/1/claims/c0",
        { status: name.toLowerCase() },
      ]);
      assert.equal(await page.locator(".research article").count(), 1);
    }
    assert(
      await page
        .locator('[data-role="topic-detail"]')
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
    control.reject = true;
    await status.selectOption("verified");
    await button("Reload research").waitFor();
    assert.equal(await group("Disputed").count(), 1);
    await input.fill("Another");
    await button("Add claim").click();
    await button("Reload research").waitFor();
    assert.equal(await input.inputValue(), "Another");
    assert.equal(await page.getByLabel("Evidence source").inputValue(), "s1");
    control.reject = false;
    control.lost = true;
    const gate = Promise.withResolvers();
    control.waitWrite = gate.promise;
    await button("Add claim").click();
    assert(await button("Add claim").isDisabled());
    await button("Add claim").evaluate((button) => button.form.requestSubmit());
    gate.resolve();
    await button("Reload research").click();
    await group("Open").waitFor();
    assert.equal(writes.length, 8);
    state.claims.push({
      id: "c2",
      sourceId: "s0",
      text: "Third",
      status: "verified",
    });
    page.once("dialog", d=>d.accept());
    await button("Back to Topics").click();
    await open();
    for (const name of ["Open", "Verified", "Disputed"])
      await group(name).waitFor();
  });
}

test("Saving another citation preserves the evidence for an in-progress claim", async (t) => {
  const { page, open, button, writes, state } = await studio(t);
  state.sources.push({ id: "s0", kind: "citation", value: "First report" });
  await open();
  await page.getByLabel("Claim text").fill("Observation from the first report");
  await page.getByLabel("Source URL").fill("https://example.org/second");
  await button("Add source").click();
  await page.locator(".research li").nth(1).waitFor();
  assert.equal(await page.getByLabel("Evidence source").inputValue(), "s0");
  await button("Add claim").click();
  await page.locator(".research article").waitFor();
  assert.equal(writes.at(-1)[2].sourceId, "s0");
});

test("One pending status change preserves other claims and keyboard focus", async (t) => {
  const { page, open, state, writes, control } = await studio(t);
  state.sources.push({ id: "s0", kind: "citation", value: "Notes" });
  for (const text of ["First", "Second"]) {
    state.claims.push({ id: text, sourceId: "s0", text, status: "open" });
  }
  await open();
  const gate = Promise.withResolvers();
  control.waitWrite = gate.promise;
  const first = page.getByLabel("Status for First");
  await first.press("v");
  assert(await first.isDisabled());
  await first.evaluate((select) => {
    select.value = "disputed";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  gate.resolve();
  await page
    .getByRole("region", { name: "Verified" })
    .getByLabel("Status for First")
    .waitFor();
  await page.waitForSelector("#claim-status-First:focus");
  assert.equal(await page.getByLabel("Status for Second").inputValue(), "open");
  assert.deepEqual(writes, [
    ["PATCH", "/api/topics/1/claims/First", { status: "verified" }],
  ]);
});
