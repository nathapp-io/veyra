import test from "node:test";
import assert from "node:assert/strict";
import { studio } from "./research-browser.mjs";

test("Research recovery from archived detail, inert citations and confirmed writes", async (t) => {
  const { page, button, open, control, requests, writes } = await studio(t);
  control.failRead = true;
  await button("Open navigation").click();
  await button("Archive").click();
  await open();
  await button("Retry").click();
  const input = page.getByLabel("Source URL");
  await input.fill("https://example.org");
  assert.deepEqual(
    requests.filter((p) => p.endsWith("/research")),
    ["/api/topics/1/research", "/api/topics/1/research"],
  );
  assert(await button("Add claim").isDisabled());
  control.reject = true;
  await button("Add source").click();
  await button("Reload research").waitFor();
  assert.equal(await input.inputValue(), "https://example.org");
  control.reject = false;
  control.lost = true;
  await button("Add source").click();
  await button("Reload research").waitFor();
  await button("Reload research").click();
  await page
    .getByText("https://example.org", { exact: true })
    .first()
    .waitFor();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], [
    "POST",
    "/api/topics/1/sources",
    { kind: "url", value: "https://example.org" },
  ]);
  control.lost = false;
  await page.getByLabel("Source type").selectOption("citation");
  const citation = page.getByRole("textbox", { name: "Citation", exact: true });
  await citation.fill("a".repeat(1000) + " ");
  assert(await button("Add source").isDisabled());
  const raw = "<img src=x>" + "Z".repeat(500);
  await citation.fill(" " + raw + " ");
  const gate = Promise.withResolvers();
  control.waitWrite = gate.promise;
  await button("Add source").click();
  assert(await button("Add source").isDisabled());
  await button("Add source").evaluate((button) => button.form.requestSubmit());
  gate.resolve();
  await page.locator("li").filter({ hasText: raw }).waitFor();
  assert.deepEqual(writes[2], [
    "POST",
    "/api/topics/1/sources",
    { kind: "citation", value: raw },
  ]);
  assert.equal(writes.length, 3);
  assert.equal(await page.locator(".research img,.research a").count(), 0);
});

for (const delayed of ["read", "source", "claim", "status"]) {
  test("Changing topic discards late " + delayed, async (t) => {
    const { page, button, open, state, control } = await studio(t);
    state.sources.push({ id: "s", value: "A only", kind: "citation" });
    state.claims.push({
      id: "c",
      sourceId: "s",
      text: "First",
      status: "open",
    });
    const gate = Promise.withResolvers();
    control[delayed === "read" ? "waitRead" : "waitWrite"] = gate.promise;
    await open();
    if (delayed === "source") {
      await page.getByLabel("Source URL").fill("https://example.org");
      await button("Add source").click();
    }
    if (delayed === "claim") {
      await page.getByLabel("Claim text").fill("Late");
      await button("Add claim").click();
    }
    if (delayed === "status")
      await page.getByLabel("Status for First").selectOption("verified");
    page.once("dialog", d=>d.accept());
    await button("Back to Topics").click();
    await open("Beta");
    await page.getByText(/Add a source before/).waitFor();
    const done = page.waitForResponse((r) => r.url().includes("/topics/1/"));
    gate.resolve();
    assert.equal(await (await done).finished(), null);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    assert.equal(
      await page.locator(".research li,.research article").count(),
      0,
    );
  });
}

test("Prepare brief preserves pending research without submitting it", async t=>{
  const {page,open,button,state,writes}=await studio(t);
  state.sources.push({id:"s0",kind:"citation",value:"Saved source"});
  state.claims.push({id:"c0",sourceId:"s0",text:"Saved claim",status:"verified"});
  await page.route("**/api/topics/1/brief",route=>route.fulfill({json:{ret:0,data:{history:[],verified:[],openCount:0,disputedCount:0,previewToken:"one"}}}));
  await open();
  await page.getByLabel("Source URL").fill("https://example.org/second");
  await page.getByLabel("Claim text").fill("Pending");
  await button("Prepare brief →").click();
  await button("Check sources").click();
  assert.equal(await page.getByLabel("Source URL").inputValue(),"https://example.org/second");
  assert.equal(await page.getByLabel("Claim text").inputValue(),"Pending");
  assert.deepEqual(writes,[]);
});
