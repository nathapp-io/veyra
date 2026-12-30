import test from "node:test";
import assert from "node:assert/strict";
import { studio, spyStudio } from "./research-browser.mjs";

const envelope = (data) => ({ ret: 0, data });
const NAMES = { source: "Explore citations", claim: "Explore claims" };

/** Each kind's assistance is addressed by its own accessible name, never by position. */
const panelFor = (page, kind) => page.getByRole("region", { name: NAMES[kind] });

async function routes(page, items, reply) {
  const calls = [];
  await page.route("**/api/ai/options", (route) => route.fulfill({ json: envelope({ prompt: "Reply with OK", pairs: [{ provider: "alpha", modelId: "one" }] }) }));
  await page.route("**/api/ai/suggest", async (route) => {
    calls.push(route.request().postDataJSON());
    if (reply) return reply(route, calls.length);
    await route.fulfill({ json: envelope({ items }) });
  });
  return calls;
}

async function previewFor(page, kind) {
  const panel = panelFor(page, kind);
  await panel.getByRole("button", { name: NAMES[kind] }).click();
  await panel.getByLabel("Suggestion provider").selectOption("alpha");
  await panel.getByLabel("Suggestion model").selectOption("one");
  await panel.getByLabel("Suggestion query").fill("Lens");
  await panel.getByRole("button", { name: "Preview request" }).click();
  return panel;
}

async function assistance(page, kind, items = ["https://example.org/lead"]) {
  const calls = await routes(page, items);
  await previewFor(page, kind);
  return calls;
}

async function send(page, kind) {
  const panel = panelFor(page, kind);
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
  const panel = panelFor(page, "source");
  await panel.getByText("Provider: alpha", { exact: true }).waitFor();
  await send(page, "source");
  // The click resolves before the request reaches the route handler, so wait
  // for the rendered reply before reading what was sent.
  await panel.getByRole("button", { name: "Review https://example.org/lead" }).waitFor();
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
  // The typed value is already on the page; wait for the saved list entry.
  await page.locator("li").filter({ hasText: "Final citation" }).waitFor();
  assert.deepEqual(writes, [["POST", "/api/topics/1/sources", { kind: "citation", value: "Final citation" }]]);
});

test("AC-12–13: Apply rejects invalid edits and is disabled for populated or busy destinations", async (t) => {
  const { page, open, state, control, button } = await studio(t);
  state.sources.push({ id: "s1", kind: "citation", value: "Evidence" });
  await open();
  await page.getByLabel("Source type").selectOption("citation");
  await assistance(page, "source", ["Valid lead"]);
  const panel = panelFor(page, "source");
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
  await review.fill("x".repeat(1000));
  assert.equal(await apply.isDisabled(), false, "a 1000-code-point citation review is allowed");
  await review.fill("x".repeat(1000) + " ");
  assert.equal(await apply.isDisabled(), true, "trailing padding does not shrink an over-limit citation edit");
  await review.fill(" " + "x".repeat(1000));
  assert.equal(await apply.isDisabled(), true, "leading padding does not shrink an over-limit citation edit");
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
  const panel = panelFor(page, "claim");
  // The click resolves before the request reaches the route handler, so wait
  // for the rendered reply before reading what was sent.
  await panel.getByRole("button", { name: "Review Suggested claim" }).waitFor();
  assert.deepEqual(calls, [{ provider: "alpha", modelId: "one", kind: "claim", query: "Lens", prompt: "Suggest claim ideas as a JSON array of strings. Input: Lens" }]);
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
  await review.fill("x".repeat(1000));
  assert.equal(await apply.isDisabled(), false, "a 1000-code-point claim review is allowed");
  await review.fill("x".repeat(1000) + " ");
  assert.equal(await apply.isDisabled(), true, "trailing padding does not shrink an over-limit claim edit");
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
  const claim = panelFor(page, "claim");
  await claim.getByRole("button", { name: NAMES.claim }).click();
  await claim.getByLabel("Suggestion provider").selectOption("alpha");
  await claim.getByLabel("Suggestion model").selectOption("one");
  await claim.getByLabel("Suggestion query").fill("Lens");
  await claim.getByRole("button", { name: "Preview request" }).click();
  await page.getByLabel("Evidence source").selectOption("s2");
  await page.getByLabel("Evidence source").selectOption("s1");
  const resetClaim = panelFor(page, "claim");
  assert.equal(await resetClaim.getByTestId("suggestion-preview").count(), 0);
  await resetClaim.getByRole("button", { name: NAMES.claim }).click();
  await resetClaim.getByLabel("Suggestion provider").selectOption("alpha");
  await resetClaim.getByLabel("Suggestion model").selectOption("one");
  await resetClaim.getByLabel("Suggestion query").fill("Lens");
  await resetClaim.getByRole("button", { name: "Preview request" }).click();
  await resetClaim.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByLabel("Evidence source").selectOption("s2");
  gate.resolve();
  await page.waitForTimeout(100);
  const freshClaim = panelFor(page, "claim");
  assert.equal(await freshClaim.getByRole("button", { name: NAMES.claim }).count(), 1);
  assert.equal(await freshClaim.getByText("Late idea", { exact: true }).count(), 0);
  await page.getByLabel("Source type").selectOption("citation");
  const citation = panelFor(page, "source");
  await citation.getByRole("button", { name: NAMES.source }).click();
  await citation.getByLabel("Suggestion provider").selectOption("alpha");
  await citation.getByLabel("Suggestion model").selectOption("one");
  await citation.getByLabel("Suggestion query").fill("Lens");
  await citation.getByRole("button", { name: "Preview request" }).click();
  await page.getByLabel("Source type").selectOption("url");
  await page.getByLabel("Source type").selectOption("citation");
  const freshCitation = panelFor(page, "source");
  assert.equal(await freshCitation.getByRole("button", { name: NAMES.source }).count(), 1);
  assert.equal(await freshCitation.getByTestId("suggestion-preview").count(), 0);
  assert.equal(calls.length, 1);
});

test("AC-13: an open claim review blocks a new request until it is discarded, and a later failure leaves none", async (t) => {
  const { page, open, state } = await studio(t);
  state.sources.push({ id: "s1", kind: "citation", value: "Evidence" });
  await open();
  const calls = await routes(page, null, (route, count) =>
    count === 1 ? route.fulfill({ json: envelope({ items: ["Suggested claim"] }) }) : route.fulfill({ status: 503, body: "unavailable" }),
  );
  const claim = await previewFor(page, "claim");
  await claim.getByRole("button", { name: "Send", exact: true }).click();
  await claim.getByRole("button", { name: "Review Suggested claim" }).click();
  await claim.getByLabel("Review suggestion").fill("Edited claim");
  assert.equal(await claim.getByRole("button", { name: "Preview request" }).isDisabled(), true, "a review holds the next request");
  assert.equal(await claim.getByLabel("Suggestion query").isDisabled(), true, "the reviewed request's controls are locked");
  assert.equal(await claim.getByLabel("Suggestion provider").isDisabled(), true);
  assert.equal(await claim.getByLabel("Review suggestion").inputValue(), "Edited claim");
  await page.waitForTimeout(100);
  assert.equal(calls.length, 1, "no request left while the edit was open");
  await claim.getByRole("button", { name: "Discard" }).click();
  assert.equal(await claim.getByLabel("Review suggestion").count(), 0);
  assert.equal(await claim.getByRole("button", { name: "Preview request" }).isDisabled(), false);
  await claim.getByRole("button", { name: "Preview request" }).click();
  await claim.getByRole("button", { name: "Send", exact: true }).click();
  await claim.getByText("Suggestions unavailable", { exact: true }).waitFor();
  assert.equal(calls.length, 2);
  assert.equal(await claim.getByLabel("Review suggestion").count(), 0, "the failed request leaves no review");
  assert.equal(await claim.getByRole("list", { name: "Unverified suggestions" }).count(), 0, "the failed request leaves no items");
  assert.equal(await page.getByLabel("Claim text").inputValue(), "");
});

async function openAssistance(panel, name, kind) {
  await panel.getByRole("button", { name }).click();
  await panel.getByLabel("Suggestion provider").selectOption("alpha");
  await panel.getByLabel("Suggestion model").selectOption("one");
  await panel.getByLabel("Suggestion query").fill("Lens");
  await panel.getByRole("button", { name: "Preview request" }).click();
  if (kind === "pending") await panel.getByRole("button", { name: "Send", exact: true }).click();
}

async function leaveResearch(page, button) {
  await button("Back to topic").click();
  await button("Back to Topics").click();
}

test("AC-14: Alpha–Beta–Alpha invalidates a ready claim preview", async (t) => {
  const { page, open, state, button } = await studio(t);
  state.sources.push({ id: "s1", kind: "citation", value: "Alpha evidence" });
  const calls = await routes(page, ["Unexpected claim idea"]);
  await open();
  const claim = await previewFor(page, "claim");
  await claim.getByTestId("suggestion-preview").waitFor();
  assert.equal(await claim.getByRole("button", { name: "Send", exact: true }).isEnabled(), true);
  await leaveResearch(page, button);
  await open("Beta");
  assert.equal(await panelFor(page, "claim").count(), 0, "Alpha's assistance is absent on Beta without evidence");
  await leaveResearch(page, button);
  await open();
  const fresh = panelFor(page, "claim");
  await fresh.waitFor();
  assert.equal(await fresh.getByTestId("suggestion-preview").count(), 0, "no ready preview survives returning to Alpha");
  assert.equal(await fresh.getByRole("button", { name: NAMES.claim }).count(), 1, "claim assistance starts closed");
  assert.equal(await fresh.getByRole("button", { name: "Send", exact: true }).count(), 0, "the old request cannot be sent");
  assert.equal(await fresh.getByRole("list", { name: "Unverified suggestions" }).count(), 0, "no suggestions survive");
  assert.equal(await fresh.getByLabel("Review suggestion").count(), 0, "no review survives");
  assert.equal(calls.length, 0, "previewing and switching topics never sends a request");
});

test("AC-14: Alpha–Beta–Alpha invalidates a settled claim list and its open review", async (t) => {
  const { page, open, state, button } = await studio(t);
  state.sources.push({ id: "s1", kind: "citation", value: "Alpha evidence" });
  await routes(page, ["Settled claim idea"]);
  await open();
  const claim = await previewFor(page, "claim");
  await claim.getByRole("button", { name: "Send", exact: true }).click();
  await claim.getByRole("button", { name: "Review Settled claim idea" }).click();
  await claim.getByLabel("Review suggestion").fill("Edited claim review");
  await leaveResearch(page, button);
  await open("Beta");
  await leaveResearch(page, button);
  await open();
  const fresh = panelFor(page, "claim");
  await fresh.getByRole("button", { name: NAMES.claim }).waitFor();
  assert.equal(await fresh.getByTestId("suggestion-preview").count(), 0, "no preview survives");
  assert.equal(await fresh.getByRole("list", { name: "Unverified suggestions" }).count(), 0, "no returned list survives");
  assert.equal(await fresh.getByLabel("Review suggestion").count(), 0, "no review survives");
  assert.equal(await page.getByText("Edited claim review").count(), 0, "the edited review is gone");
  assert.equal(await fresh.getByText("Settled claim idea", { exact: true }).count(), 0);
});

for (const outcome of ["success", "failure"]) {
  test(`AC-14: topic switching invalidates pending claim sessions (${outcome})`, async (t) => {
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
    const claim = panelFor(page, "claim");
    await openAssistance(claim, NAMES.claim, "pending");
    await leaveResearch(page, button);
    await open("Beta");
    await leaveResearch(page, button);
    await open();
    gate.resolve();
    const freshPending = panelFor(page, "claim");
    // Reopening Research loads it again; wait for the fresh panel before
    // giving the stale reply time to (wrongly) land.
    await freshPending.getByRole("button", { name: NAMES.claim }).waitFor();
    await page.waitForTimeout(100);
    assert.equal(await freshPending.getByRole("button", { name: NAMES.claim }).count(), 1);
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
      const sourcePanel = panelFor(page, "source");
      await openAssistance(sourcePanel, NAMES.source, "pending");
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
      const freshSource = panelFor(page, "source");
      assert.equal(await freshSource.getByRole("button", { name: NAMES.source }).count(), 1);
      assert.equal(await freshSource.getByText("Stale citation", { exact: true }).count(), 0);
      assert.equal(await freshSource.getByRole("alert").count(), 0);
    });
  }
}

test("AC-1: Studio-to-Research mounts the shared panel with source and claim kinds", async (t) => {
  const { page, open, state } = await spyStudio(t);
  state.sources.push({ id: "s1", kind: "citation", value: "Saved evidence" });
  await open();
  const kinds = () => page.evaluate(() => window.__suggestionSpy.mounts.map((mount) => mount.kind));
  await page.getByRole("button", { name: "Explore claims" }).waitFor();
  assert.deepEqual([...new Set(await kinds())], ["claim"], "URL mode offers only claim assistance");
  await page.getByLabel("Source type").selectOption("citation");
  await page.getByRole("button", { name: "Explore citations" }).waitFor();
  await page.getByRole("button", { name: "Explore claims" }).waitFor();
  assert.deepEqual([...new Set(await kinds())].sort(), ["claim", "source"]);
  await page.getByRole("button", { name: "Explore citations" }).click();
  await page.getByRole("button", { name: "Explore claims" }).click();
  assert.deepEqual(await page.evaluate(() => window.__suggestionSpy.opened), ["source", "claim"]);
});
