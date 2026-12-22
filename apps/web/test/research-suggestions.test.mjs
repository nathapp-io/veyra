import test from "node:test";
import assert from "node:assert/strict";
import { studio } from "./research-browser.mjs";

const envelope = (data) => ({ ret: 0, data });

async function assistance(page, kind, items = ["https://example.org/lead"]) {
  const calls = [];
  await page.route("**/api/ai/options", (route) => route.fulfill({ json: envelope({ prompt: "Reply with OK", pairs: [{ provider: "alpha", modelId: "one" }] }) }));
  await page.route("**/api/ai/suggest", async (route) => {
    calls.push(route.request().postDataJSON());
    await route.fulfill({ json: envelope({ items }) });
  });
  const panel = kind === "source" ? page.locator(".suggestion-panel").first() : page.locator(".suggestion-panel").last();
  await panel.getByRole("button", { name: "Explore ideas" }).click();
  await panel.getByLabel("Suggestion provider").selectOption("alpha");
  await panel.getByLabel("Suggestion model").selectOption("one");
  await panel.getByLabel("Suggestion query").fill("Lens");
  await panel.getByRole("button", { name: "Preview request" }).click();
  return calls;
}

async function send(page, kind) {
  const panel = kind === "source" ? page.locator(".suggestion-panel").first() : page.locator(".suggestion-panel").last();
  const prompt = `Suggest ${kind} ideas as a JSON array of strings. Input: Lens`;
  assert.equal(await panel.getByTestId("suggestion-prompt").innerText(), prompt);
  await panel.getByRole("button", { name: "Send", exact: true }).click();
}

test("AC-1–6, 11: manual citation assistance previews/sends only the canonical prompt and explicitly saves", async (t) => {
  const { page, open, state, writes, button } = await studio(t);
  state.sources.push({ id: "s1", kind: "citation", value: "Saved evidence" });
  await open();
  await page.getByLabel("Source type").selectOption("citation");
  const calls = await assistance(page, "source");
  const panel = page.locator(".suggestion-panel").first();
  await panel.getByText("Provider: alpha", { exact: true }).waitFor();
  await send(page, "source");
  assert.deepEqual(calls, [{ provider: "alpha", modelId: "one", kind: "source", query: "Lens", prompt: "Suggest source ideas as a JSON array of strings. Input: Lens" }]);
  await panel.getByRole("button", { name: "Review https://example.org/lead" }).click();
  await panel.getByLabel("Review suggestion").fill("https://example.org/final");
  await panel.getByRole("button", { name: "Use idea" }).click();
  const citation = page.getByRole("textbox", { name: "Citation", exact: true });
  assert.equal(await citation.inputValue(), "https://example.org/final");
  assert.equal(await page.locator(".research a").count(), 0);
  assert.equal(writes.length, 0);
  await citation.fill("Final citation");
  await button("Add source").click();
  await page.getByText("Final citation", { exact: true }).waitFor();
  assert.deepEqual(writes, [["POST", "/api/topics/1/sources", { kind: "citation", value: "Final citation" }]]);
});

test("AC-12–13: Apply rejects invalid edits and is disabled for populated or busy destinations", async (t) => {
  const { page, open, state, control, button } = await studio(t);
  state.sources.push({ id: "s1", kind: "citation", value: "Evidence" });
  await open();
  await page.getByLabel("Source type").selectOption("citation");
  await assistance(page, "source", ["Valid lead"]);
  const panel = page.locator(".suggestion-panel").first();
  await send(page, "source");
  await panel.getByRole("button", { name: "Review Valid lead" }).click();
  const review = panel.getByLabel("Review suggestion");
  const apply = panel.getByRole("button", { name: "Use idea" });
  for (const invalid of ["\0lead", "\ud800", "   ", "two\nlines", "x".repeat(1001)]) {
    if (invalid === "\ud800") {
      await review.evaluate((node) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
        setter.call(node, "\ud800");
        node.dispatchEvent(new Event("input", { bubbles: true }));
      });
    } else await review.fill(invalid);
    assert.equal(await apply.isDisabled(), true, `invalid review rejected: ${JSON.stringify(invalid.slice(0, 20))}`);
  }
  await review.fill("Valid lead");
  await page.getByRole("textbox", { name: "Citation", exact: true }).fill("Already present");
  assert.equal(await apply.isDisabled(), true);
  await page.getByRole("textbox", { name: "Citation", exact: true }).fill("");
  const gate = Promise.withResolvers();
  control.waitWrite = gate.promise;
  await page.getByRole("textbox", { name: "Citation", exact: true }).fill("Pending save");
  await button("Add source").click();
  assert.equal(await apply.isDisabled(), true);
  gate.resolve();
});

test("AC-7: claim assistance is absent when no saved source exists", async (t) => {
  const { page, open } = await studio(t);
  await open();
  assert.equal(await page.locator(".suggestion-panel").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Add claim" }).isDisabled(), true);
});

test("AC-4, 8–10: claim suggestions bind to selected evidence and explicit save records Open", async (t) => {
  const { page, open, state, writes, button } = await studio(t);
  state.sources.push({ id: "s1", kind: "citation", value: "First evidence" }, { id: "s2", kind: "citation", value: "Second evidence" });
  await open();
  const calls = await assistance(page, "claim", ["Suggested claim"]);
  await send(page, "claim");
  assert.deepEqual(calls, [{ provider: "alpha", modelId: "one", kind: "claim", query: "Lens", prompt: "Suggest claim ideas as a JSON array of strings. Input: Lens" }]);
  const panel = page.locator(".suggestion-panel").last();
  await panel.getByRole("button", { name: "Review Suggested claim" }).click();
  const review = panel.getByLabel("Review suggestion");
  const apply = panel.getByRole("button", { name: "Use idea" });
  for (const invalid of ["\0lead", "\ud800", "   ", "two\nlines", "x".repeat(1001)]) {
    if (invalid === "\ud800") {
      await review.evaluate((node) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
        setter.call(node, "\ud800");
        node.dispatchEvent(new Event("input", { bubbles: true }));
      });
    } else await review.fill(invalid);
    assert.equal(await apply.isDisabled(), true, `invalid claim review rejected: ${JSON.stringify(invalid.slice(0, 20))}`);
  }
  await review.fill("Final claim");
  await panel.getByRole("button", { name: "Use idea" }).click();
  assert.equal(await page.getByLabel("Claim text").inputValue(), "Final claim");
  assert.equal(writes.length, 0);
  await button("Add claim").click();
  await page.getByRole("region", { name: "Open" }).getByText("Final claim", { exact: true }).waitFor();
  assert.deepEqual(writes, [["POST", "/api/topics/1/claims", { sourceId: "s1", text: "Final claim" }]]);
  assert.equal(state.claims[0].status, "open");
});

test("AC-14–15: changing claim source or citation mode invalidates ready and pending sessions", async (t) => {
  const { page, open, state } = await studio(t);
  state.sources.push({ id: "s1", kind: "citation", value: "First" }, { id: "s2", kind: "citation", value: "Second" });
  await open();
  const calls = [];
  const gate = Promise.withResolvers();
  await page.route("**/api/ai/options", (route) => route.fulfill({ json: envelope({ prompt: "Reply with OK", pairs: [{ provider: "alpha", modelId: "one" }] }) }));
  await page.route("**/api/ai/suggest", async (route) => {
    calls.push(route.request().postDataJSON());
    await gate.promise;
    await route.fulfill({ json: envelope({ items: ["Late idea"] }) });
  });
  const claim = page.locator(".suggestion-panel").last();
  await claim.getByRole("button", { name: "Explore ideas" }).click();
  await claim.getByLabel("Suggestion provider").selectOption("alpha");
  await claim.getByLabel("Suggestion model").selectOption("one");
  await claim.getByLabel("Suggestion query").fill("Lens");
  await claim.getByRole("button", { name: "Preview request" }).click();
  await page.getByLabel("Evidence source").selectOption("s2");
  await page.getByLabel("Evidence source").selectOption("s1");
  const resetClaim = page.locator(".suggestion-panel").last();
  assert.equal(await resetClaim.getByTestId("suggestion-preview").count(), 0);
  await resetClaim.getByRole("button", { name: "Explore ideas" }).click();
  await resetClaim.getByLabel("Suggestion provider").selectOption("alpha");
  await resetClaim.getByLabel("Suggestion model").selectOption("one");
  await resetClaim.getByLabel("Suggestion query").fill("Lens");
  await resetClaim.getByRole("button", { name: "Preview request" }).click();
  await resetClaim.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByLabel("Evidence source").selectOption("s2");
  gate.resolve();
  await page.waitForTimeout(100);
  const freshClaim = page.locator(".suggestion-panel").last();
  assert.equal(await freshClaim.getByRole("button", { name: "Explore ideas" }).count(), 1);
  assert.equal(await freshClaim.getByText("Late idea", { exact: true }).count(), 0);
  await page.getByLabel("Source type").selectOption("citation");
  const citation = page.locator(".suggestion-panel").first();
  await citation.getByRole("button", { name: "Explore ideas" }).click();
  await citation.getByLabel("Suggestion provider").selectOption("alpha");
  await citation.getByLabel("Suggestion model").selectOption("one");
  await citation.getByLabel("Suggestion query").fill("Lens");
  await citation.getByRole("button", { name: "Preview request" }).click();
  await page.getByLabel("Source type").selectOption("url");
  await page.getByLabel("Source type").selectOption("citation");
  const freshCitation = page.locator(".suggestion-panel").first();
  assert.equal(await freshCitation.getByRole("button", { name: "Explore ideas" }).count(), 1);
  assert.equal(await freshCitation.getByTestId("suggestion-preview").count(), 0);
  assert.equal(calls.length, 1);
});

async function openAssistance(page, panel, kind) {
  await panel.getByRole("button", { name: "Explore ideas" }).click();
  await panel.getByLabel("Suggestion provider").selectOption("alpha");
  await panel.getByLabel("Suggestion model").selectOption("one");
  await panel.getByLabel("Suggestion query").fill("Lens");
  await panel.getByRole("button", { name: "Preview request" }).click();
  if (kind === "pending") await panel.getByRole("button", { name: "Send", exact: true }).click();
}

async function leaveResearch(page, button) {
  await button("Back to topic").click();
  await button("Close").click();
}

for (const outcome of ["success", "failure"]) {
  test(`AC-14: topic switching invalidates ready and pending claim sessions (${outcome})`, async (t) => {
    const { page, open, state, button } = await studio(t);
    state.sources.push({ id: "s1", kind: "citation", value: "Alpha evidence" });
    const gate = Promise.withResolvers();
    await page.route("**/api/ai/options", (route) => route.fulfill({ json: envelope({ prompt: "Reply with OK", pairs: [{ provider: "alpha", modelId: "one" }] }) }));
    await page.route("**/api/ai/suggest", async (route) => {
      await gate.promise;
      if (outcome === "failure") return route.fulfill({ status: 503, body: "unavailable" });
      return route.fulfill({ json: envelope({ items: ["Stale topic idea"] }) });
    });
    await open();
    const claim = page.locator(".suggestion-panel").last();
    await openAssistance(page, claim, "ready");
    await leaveResearch(page, button);
    await open();
    const freshReady = page.locator(".suggestion-panel").last();
    assert.equal(await freshReady.getByTestId("suggestion-preview").count(), 0);
    await openAssistance(page, freshReady, "pending");
    await leaveResearch(page, button);
    await open("Beta");
    await leaveResearch(page, button);
    await open();
    gate.resolve();
    await page.waitForTimeout(100);
    const freshPending = page.locator(".suggestion-panel").last();
    assert.equal(await freshPending.getByRole("button", { name: "Explore ideas" }).count(), 1);
    assert.equal(await freshPending.getByText("Stale topic idea", { exact: true }).count(), 0);
    assert.equal(await freshPending.getByRole("alert").count(), 0);
  });
}

for (const exit of ["mode", "research"]) {
  for (const outcome of ["success", "failure"]) {
    test(`AC-15: pending citation ${outcome} is inert after leaving via ${exit}`, async (t) => {
      const { page, open, state, button } = await studio(t);
      state.sources.push({ id: "s1", kind: "citation", value: "Evidence" });
      const gate = Promise.withResolvers();
      await page.route("**/api/ai/options", (route) => route.fulfill({ json: envelope({ prompt: "Reply with OK", pairs: [{ provider: "alpha", modelId: "one" }] }) }));
      await page.route("**/api/ai/suggest", async (route) => {
        await gate.promise;
        if (outcome === "failure") return route.fulfill({ status: 503, body: "unavailable" });
        return route.fulfill({ json: envelope({ items: ["Stale citation"] }) });
      });
      await open();
      await page.getByLabel("Source type").selectOption("citation");
      const sourcePanel = page.locator(".suggestion-panel").first();
      await openAssistance(page, sourcePanel, "pending");
      if (exit === "mode") {
        await page.getByLabel("Source type").selectOption("url");
        await page.getByLabel("Source type").selectOption("citation");
      } else {
        await leaveResearch(page, button);
        await open();
        await page.getByLabel("Source type").selectOption("citation");
      }
      gate.resolve();
      await page.waitForTimeout(100);
      const freshSource = page.locator(".suggestion-panel").first();
      assert.equal(await freshSource.getByRole("button", { name: "Explore ideas" }).count(), 1);
      assert.equal(await freshSource.getByText("Stale citation", { exact: true }).count(), 0);
      assert.equal(await freshSource.getByRole("alert").count(), 0);
    });
  }
}
