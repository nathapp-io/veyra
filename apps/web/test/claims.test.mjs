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
        .locator("dialog[open]")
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
    await button("Close").click();
    await open();
    for (const name of ["Open", "Verified", "Disputed"])
      await group(name).waitFor();
  });
}
