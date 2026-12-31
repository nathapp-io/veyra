// US-006: write and freeze a direction in the built studio. Every scenario
// enters through the built Next app, captures the browser requests and asserts
// only relative /api/topics requests are made.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  briefView,
  historyEntry,
  snapshot,
  evidence,
  post,
  ok,
  httpError,
  token,
} from "./brief-browser.mjs";

const token2 = "b".repeat(64);
const token3 = "c".repeat(64);

const briefPath = (topicId) => `/api/topics/${topicId}/brief`;
const writes = (requests, topicId) =>
  requests.filter(
    (entry) => entry.path === briefPath(topicId) && entry.method === "POST",
  );
const reads = (requests, topicId) =>
  requests.filter(
    (entry) => entry.path === briefPath(topicId) && entry.method === "GET",
  );
const captured = (entry) => JSON.parse(entry.body);

/** Set a controlled textarea the way a paste with unusual input would. */
async function setDirection(page, value) {
  await page.getByLabel("Direction").evaluate((el, next) => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    ).set;
    setter.call(el, next);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

/** Poll a locator's trimmed text until it matches, so no fixed sleeps. */
async function waitForText(locator, expected, timeout = 5000) {
  const deadline = Date.now() + timeout;
  let last = "";
  for (;;) {
    try {
      last = ((await locator.textContent()) ?? "").trim();
    } catch {
      last = "";
    }
    if (last === expected) return;
    if (Date.now() > deadline) {
      throw new Error(
        `Expected text ${JSON.stringify(expected)} but saw ${JSON.stringify(last)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** The focused element, its label text and its visible focus ring. */
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return null;
    const style = getComputedStyle(el);
    return {
      tag: el.tagName,
      text: (el.textContent ?? "").trim(),
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
    };
  });

function assertFocusRing(info, label) {
  assert.ok(info, `${label}: an element is focused`);
  assert.notEqual(
    info.outlineStyle,
    "none",
    `${label}: focus outline is drawn (${info.outlineStyle})`,
  );
  assert.ok(
    Number.parseFloat(info.outlineWidth) > 0,
    `${label}: focus outline is at least 1px (${info.outlineWidth})`,
  );
}

/** Tab forward from the current focus until an element matches. */
async function tabTo(page, matches, limit = 15) {
  for (let step = 0; step < limit; step += 1) {
    await page.keyboard.press("Tab");
    const info = await focused(page);
    if (matches(info)) return info;
  }
  return null;
}

const versions = (brief) =>
  brief
    .locator('[data-role="brief-history"] > li')
    .evaluateAll((els) => els.map((el) => el.dataset.version));

// --- AC-1: initial direction comes from the latest frozen snapshot ---------

test("AC-1: a new topic starts blank and a topic with history starts with its latest frozen direction", async (t) => {
  const fresh = post(1, "Fresh topic");
  const frozen = post(2, "Frozen topic");
  const freshItems = [
    evidence("c1", "Fresh claim", "https://example.org/fresh"),
  ];
  const frozenItems = [
    evidence("c2", "Frozen claim", "https://example.org/frozen"),
  ];
  const { brief, openBrief, button, detail, page } = await studio(t, {
    active: [fresh, frozen],
    briefs: {
      [fresh.id]: briefView({ verified: freshItems }),
      [frozen.id]: briefView({
        verified: frozenItems,
        history: [
          historyEntry(
            snapshot(frozen.id, 1, "First frozen direction", frozenItems),
            false,
          ),
          historyEntry(
            snapshot(frozen.id, 2, "Latest frozen direction", frozenItems),
            true,
          ),
        ],
      }),
    },
  });

  await openBrief(fresh.id);
  await brief().getByText("Fresh claim", { exact: true }).waitFor();
  assert.equal(
    await page.getByLabel("Direction").inputValue(),
    "",
    "a brief without history starts with a blank direction",
  );

  await button("Back to Topics").click();
  await detail().waitFor({ state: "hidden" });

  await openBrief(frozen.id);
  await brief().getByText("Frozen claim", { exact: true }).waitFor();
  await waitForInput(page, "Direction", "Latest frozen direction");
});

/** Poll a labeled control's value until it matches. */
async function waitForInput(page, label, expected, timeout = 5000) {
  const field = page.getByLabel(label);
  const deadline = Date.now() + timeout;
  let last = "";
  for (;;) {
    last = await field.inputValue();
    if (last === expected) return;
    if (Date.now() > deadline) {
      throw new Error(
        `Expected ${label} to be ${JSON.stringify(expected)} but saw ${JSON.stringify(last)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

// --- AC-2: a Research round trip keeps the typed direction -----------------

test("AC-2: after checking sources, freezing sends the preserved draft with the refreshed preview token", async (t) => {
  const topic = post(1, "Round trip draft");
  const draft = "My own direction for this draft";
  const items = [
    evidence("c1", "Initial preview claim", "https://example.org/first"),
  ];
  const first = briefView({
    verified: items,
    history: [
      historyEntry(
        snapshot(topic.id, 1, "Latest frozen direction", items),
        false,
      ),
    ],
  });
  const refreshed = briefView({
    previewToken: token2,
    verified: [
      ...items,
      evidence("c2", "Newly verified claim", "https://example.org/second"),
    ],
    history: first.history,
  });
  const saved = briefView({
    previewToken: token3,
    verified: refreshed.verified,
    history: [
      historyEntry(snapshot(topic.id, 2, draft, refreshed.verified)),
      ...refreshed.history,
    ],
  });
  const research = {
    sources: [{ id: "s1", kind: "citation", value: "Field notes" }],
    claims: [
      {
        id: "c2",
        sourceId: "s1",
        text: "Newly verified claim",
        status: "verified",
      },
    ],
  };
  const { brief, openBrief, button, page, fixture, requests } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: first },
    research: { [topic.id]: research },
    intercept: async ({ route, request, url }) => {
      if (request.method() === "POST" && url.pathname === briefPath(topic.id)) {
        await route.fulfill(ok(saved, 201));
        return true;
      }
      return false;
    },
  });

  await openBrief(topic.id);
  await brief().getByText("Initial preview claim", { exact: true }).waitFor();
  await waitForInput(page, "Direction", "Latest frozen direction");

  await page.getByLabel("Direction").fill(draft);
  await button("Check sources").click();
  const panel = page.getByRole("region", {
    name: "Topic research",
    exact: true,
  });
  await panel.getByText("Newly verified claim", { exact: true }).waitFor();

  fixture.setBrief(topic.id, refreshed);
  await panel
    .getByRole("button", { name: "Back to brief", exact: true })
    .click();
  await brief().getByText("Newly verified claim", { exact: true }).waitFor();
  assert.equal(reads(requests, topic.id).length, 2, "returning refreshes");
  assert.equal(
    await page.getByLabel("Direction").inputValue(),
    draft,
    "the unsaved draft survives with the refreshed evidence",
  );
  assert.notEqual(refreshed.previewToken, first.previewToken);
  assert.equal(writes(requests, topic.id).length, 0);

  await button("Confirm brief").click();
  await waitForText(brief().locator('[data-role="brief-label"]'), "Snapshot 2");
  assert.deepEqual(writes(requests, topic.id).map(captured), [
    { direction: draft, previewToken: refreshed.previewToken },
  ]);
  assert.deepEqual(await versions(brief()), ["2", "1"]);
  await button("Open snapshot 2").click();
  const savedDetail = brief().locator('[data-role="snapshot-detail"]');
  await waitForText(savedDetail.locator('[data-role="snapshot-direction"]'), draft);
  await savedDetail.getByText("Newly verified claim", { exact: true }).waitFor();
});

// --- AC-3: closing or changing the topic discards the draft ----------------

test("AC-3: confirming topic exit discards the unsaved direction without carrying it to another session", async (t) => {
  const first = post(1, "Topic with history");
  const second = post(2, "Topic without history");
  const items = [evidence("c1", "First claim", "https://example.org/first")];
  const otherItems = [
    evidence("c2", "Second claim", "https://example.org/second"),
  ];
  const { brief, openBrief, button, detail, page } = await studio(t, {
    active: [first, second],
    briefs: {
      [first.id]: briefView({
        verified: items,
        history: [
          historyEntry(snapshot(first.id, 1, "Frozen direction", items), false),
        ],
      }),
      [second.id]: briefView({ verified: otherItems }),
    },
  });

  await openBrief(first.id);
  await brief().getByText("First claim", { exact: true }).waitFor();
  await waitForInput(page, "Direction", "Frozen direction");
  await page.getByLabel("Direction").fill("Unsaved direction");
  page.once("dialog", d=>d.dismiss());
  await button("Back to Topics").click();
  assert.equal(await page.getByLabel("Direction").inputValue(),"Unsaved direction");
  page.once("dialog", d=>d.accept());
  await button("Back to Topics").click();
  await detail().waitFor({ state: "hidden" });

  await openBrief(first.id);
  await brief().getByText("First claim", { exact: true }).waitFor();
  await waitForInput(page, "Direction", "Frozen direction");

  await page.getByLabel("Direction").fill("Another unsaved direction");
  page.once("dialog", d=>d.accept());
  await button("Back to Topics").click();
  await detail().waitFor({ state: "hidden" });
  await openBrief(second.id);
  await brief().getByText("Second claim", { exact: true }).waitFor();
  assert.equal(
    await page.getByLabel("Direction").inputValue(),
    "",
    "another topic starts blank instead of carrying the previous draft",
  );
});

// --- AC-4: invalid drafts and zero evidence never write --------------------

test("AC-4: blank, over-limit raw input and zero verified claims prevent a freeze without network writes", async (t) => {
  const populated = post(1, "Populated topic");
  const empty = post(2, "Empty topic");
  const items = [
    evidence("c1", "Verified claim", "https://example.org/source"),
  ];
  const { brief, openBrief, button, detail, page, requests } = await studio(t, {
    active: [populated, empty],
    briefs: {
      [populated.id]: briefView({ verified: items }),
      [empty.id]: briefView(),
    },
  });

  await openBrief(populated.id);
  await brief().getByText("Verified claim", { exact: true }).waitFor();

  const cases = [
    {
      label: "a blank direction",
      value: "   \n   ",
      hint: /write a direction/i,
    },
    {
      label: "over-limit raw input including padding",
      value: `${"a".repeat(4000)}   `,
      hint: /4000/,
    },
    {
      label: "a direction containing a NUL",
      value: "Direction\u0000with a NUL",
      hint: /cannot be saved/i,
    },
    {
      label: "a direction with an unpaired surrogate",
      value: "Direction \ud83d alone",
      hint: /cannot be saved/i,
    },
  ];
  for (const { label, value, hint } of cases) {
    await setDirection(page, value);
    await button("Confirm brief").click();
    const element = brief().locator('[data-role="direction-hint"]');
    await element.waitFor();
    assert.match(((await element.textContent()) ?? "").trim(), hint, label);
    assert.equal(
      writes(requests, populated.id).length,
      0,
      `no network write for ${label}`,
    );
  }

  page.once("dialog", d=>d.accept());
  await button("Back to Topics").click();
  await detail().waitFor({ state: "hidden" });

  await openBrief(empty.id);
  await brief().locator('[data-role="brief-guidance"]').waitFor();
  await page.getByLabel("Direction").fill("A perfectly good direction");
  await button("Confirm brief").click();
  const block = brief().locator('[data-role="freeze-message"]');
  await block.waitFor();
  assert.match(
    ((await block.textContent()) ?? "").trim(),
    /verify at least one claim|verified/i,
    "zero verified claims are explained",
  );
  assert.equal(
    writes(requests, empty.id).length,
    0,
    "no network write without verified claims",
  );
  assert.equal(
    await page.getByLabel("Direction").inputValue(),
    "A perfectly good direction",
    "the typed direction is kept",
  );
});

// The remaining scenarios cover the failure-handling rules the story inherits
// beyond its numbered criteria: a 404 on the write path and writes attempted
// while a preview read is still pending.

test("AC-4: freezing while a preview reload is in flight writes nothing", async (t) => {
  const topic = post(1, "Pending reload");
  const items = [
    evidence("c1", "Verified claim", "https://example.org/source"),
  ];
  const gate = Promise.withResolvers();
  const held = Promise.withResolvers();
  let served = 0;
  try {
    const { brief, openBrief, button, page, requests } = await studio(t, {
      active: [topic],
      briefs: { [topic.id]: briefView({ verified: items }) },
      intercept: async ({ route, request, url }) => {
        if (request.method() === "GET" && url.pathname === briefPath(topic.id)) {
          served += 1;
          if (served > 1) {
            held.resolve();
            await gate.promise;
            await route.fulfill(ok(briefView({ verified: items })));
            return true;
          }
        }
        return false;
      },
    });

    await openBrief(topic.id);
    await brief().getByText("Verified claim", { exact: true }).waitFor();
    await page.getByLabel("Direction").fill("Wait for the reload");
    await button("Reload brief").click();
    await held.promise;

    await button("Confirm brief").click();
    const message = brief().locator('[data-role="freeze-message"]');
    await message.waitFor();
    assert.match(
      ((await message.textContent()) ?? "").trim(),
      /wait for the brief to finish loading/i,
      "the pending read is explained",
    );
    assert.equal(
      writes(requests, topic.id).length,
      0,
      "no write while the preview is still loading",
    );
    assert.equal(
      await page.getByLabel("Direction").inputValue(),
      "Wait for the reload",
    );
  } finally {
    gate.resolve();
  }
});

test("AC-11: a 404 on the freeze request shows the unavailable brief with a way back to the topics", async (t) => {
  const topic = post(1, "Vanished topic");
  const items = [
    evidence("c1", "Verified claim", "https://example.org/source"),
  ];
  const { brief, openBrief, button, detail, page, requests } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: briefView({ verified: items }) },
    // The default handler answers POST /brief with 404, as an absent topic does.
  });

  await openBrief(topic.id);
  await brief().getByText("Verified claim", { exact: true }).waitFor();
  await page.getByLabel("Direction").fill("Freeze a missing topic");
  await button("Confirm brief").click();

  const unavailable = brief().locator('[data-role="brief-unavailable"]');
  await unavailable.waitFor();
  assert.match(((await unavailable.textContent()) ?? "").trim(), /unavailable/i);
  assert.equal(writes(requests, topic.id).length, 1);
  assert.equal(
    await brief().locator('[data-role="freeze-form"]').count(),
    0,
    "the draft controls are gone once the topic is unavailable",
  );
  page.once("dialog", d=>d.accept());
  await unavailable
    .getByRole("button", { name: "Back to topics", exact: true })
    .click();
  await detail().waitFor({ state: "hidden" });
  assert.equal(
    await page.locator(`[data-topic-id="${topic.id}"]`).isVisible(),
    true,
  );
  assert.equal(await brief().count(), 0);
});

// --- AC-5: the 4000 raw code-point boundary including surrogates -----------

test("AC-5: a direction of exactly 4000 raw code points with supplementary characters freezes with its trimmed text", async (t) => {
  const topic = post(1, "Boundary topic");
  const items = [
    evidence("c1", "Verified claim", "https://example.org/source"),
  ];
  const raw = ` ${"\u{1D11E}".repeat(3998)} `;
  assert.equal(Array.from(raw).length, 4000, "the fixture is the exact limit");
  const trimmed = raw.trim();
  const created = snapshot(topic.id, 1, trimmed, items);
  const { brief, openBrief, button, page, requests } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: briefView({ verified: items }) },
    intercept: async ({ route, request, url }) => {
      if (request.method() === "POST" && url.pathname === briefPath(topic.id)) {
        await route.fulfill(
          ok(
            briefView({
              previewToken: token2,
              verified: items,
              history: [historyEntry(created, false)],
            }),
            201,
          ),
        );
        return true;
      }
      return false;
    },
  });

  await openBrief(topic.id);
  await brief().getByText("Verified claim", { exact: true }).waitFor();
  await setDirection(page, raw);
  assert.equal(
    await brief().locator('[data-role="direction-hint"]').count(),
    0,
    "the limit itself is not reported as over it",
  );
  await button("Confirm brief").click();
  await waitForText(brief().locator('[data-role="brief-label"]'), "Snapshot 1");

  const posts = writes(requests, topic.id);
  assert.equal(posts.length, 1);
  assert.equal(captured(posts[0]).direction, trimmed);
  assert.equal(Array.from(captured(posts[0]).direction).length, 3998);
  assert.equal(captured(posts[0]).previewToken, token);
});

// --- AC-6: exactly one POST with only the trimmed direction and token ------

test("AC-6: Freeze brief sends exactly one POST with only the trimmed direction and the displayed previewToken", async (t) => {
  const topic = post(1, "Freeze request");
  const items = [
    evidence("c1", "Verified claim", "https://example.org/source"),
  ];
  const created = snapshot(topic.id, 1, "Lead with the savings", items);
  const { brief, openBrief, button, page, requests } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: briefView({ verified: items }) },
    intercept: async ({ route, request, url }) => {
      if (request.method() === "POST" && url.pathname === briefPath(topic.id)) {
        await route.fulfill(
          ok(
            briefView({
              previewToken: token2,
              verified: items,
              history: [historyEntry(created, false)],
            }),
            201,
          ),
        );
        return true;
      }
      return false;
    },
  });

  await openBrief(topic.id);
  await brief().getByText("Verified claim", { exact: true }).waitFor();
  await page.getByLabel("Direction").fill("   Lead with the savings   ");
  await button("Confirm brief").click();
  await waitForText(brief().locator('[data-role="brief-label"]'), "Snapshot 1");

  const posts = writes(requests, topic.id);
  assert.equal(posts.length, 1, "exactly one write is sent");
  assert.deepEqual(Object.keys(captured(posts[0])), [
    "direction",
    "previewToken",
  ]);
  assert.equal(
    posts[0].body,
    JSON.stringify({
      direction: "Lead with the savings",
      previewToken: token,
    }),
    "only the trimmed direction and the displayed token are sent",
  );
  assert.equal(
    requests.filter((entry) => entry.method === "POST").length,
    1,
    "no other write is sent",
  );
});

// --- AC-7: a repeated submission before the response leaves one write ------

test("AC-7: a repeated submission before the first response leaves exactly one write in flight", async (t) => {
  const topic = post(1, "Pending guard");
  const items = [
    evidence("c1", "Verified claim", "https://example.org/source"),
  ];
  const created = snapshot(topic.id, 1, "Freeze once", items);
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  try {
    const { brief, openBrief, button, page, requests } = await studio(t, {
      active: [topic],
      briefs: { [topic.id]: briefView({ verified: items }) },
      intercept: async ({ route, request, url }) => {
        if (request.method() === "POST" && url.pathname === briefPath(topic.id)) {
          started.resolve();
          await gate.promise;
          await route.fulfill(
            ok(
              briefView({
                previewToken: token2,
                verified: items,
                history: [historyEntry(created, false)],
              }),
              201,
            ),
          );
          return true;
        }
        return false;
      },
    });

    await openBrief(topic.id);
    await brief().getByText("Verified claim", { exact: true }).waitFor();
    await page.getByLabel("Direction").fill("Freeze once");
    await button("Confirm brief").click();
    await started.promise;

    // Two more submissions in the same tick while the first is unanswered.
    await page.evaluate(() => {
      const form = document.querySelector('[data-role="freeze-form"]');
      form.requestSubmit();
      form.requestSubmit();
    });
    await page.waitForTimeout(200);
    assert.equal(
      writes(requests, topic.id).length,
      1,
      "only one write is in flight",
    );

    gate.resolve();
    await waitForText(
      brief().locator('[data-role="brief-label"]'),
      "Snapshot 1",
    );
    assert.equal(
      writes(requests, topic.id).length,
      1,
      "no duplicate write follows the response",
    );
  } finally {
    gate.resolve();
  }
});

// --- AC-8: a 201 shows the new clean head and keeps older flags ------------

test("AC-8: a 201 response shows the new clean head with its exact citations and preserves older review flags", async (t) => {
  const topic = post(1, "Freeze head");
  const items = [
    evidence("c1", "First verified claim", "https://example.org/first"),
    evidence(
      "c2",
      "Second verified claim",
      "Author, Field study 2021",
      "citation",
    ),
  ];
  const flagged = historyEntry(
    snapshot(topic.id, 1, "Version one direction", items),
    true,
  );
  const clean = historyEntry(
    snapshot(topic.id, 2, "Version two direction", items),
    false,
  );
  const created = snapshot(topic.id, 3, "Freeze this direction", items);
  const { brief, openBrief, button, page } = await studio(t, {
    active: [topic],
    briefs: {
      [topic.id]: briefView({
        verified: items,
        openCount: 1,
        disputedCount: 2,
        history: [flagged, clean],
      }),
    },
    intercept: async ({ route, request, url }) => {
      if (request.method() === "POST" && url.pathname === briefPath(topic.id)) {
        await route.fulfill(
          ok(
            briefView({
              previewToken: token2,
              verified: items,
              openCount: 1,
              disputedCount: 2,
              history: [flagged, clean, historyEntry(created, false)],
            }),
            201,
          ),
        );
        return true;
      }
      return false;
    },
  });

  await openBrief(topic.id);
  await brief().getByText("First verified claim", { exact: true }).waitFor();
  await page.getByLabel("Direction").fill("  Freeze this direction  ");
  await button("Confirm brief").click();
  await waitForText(brief().locator('[data-role="brief-label"]'), "Snapshot 3");

  assert.deepEqual(await versions(brief()), ["3", "2", "1"]);
  for (const [version, flaggedCount] of [
    ["3", 0],
    ["2", 0],
    ["1", 1],
  ]) {
    assert.equal(
      await brief()
        .locator(`[data-version="${version}"] [data-role="needs-review"]`)
        .count(),
      flaggedCount,
      `version ${version} review flag`,
    );
  }
  assert.equal(
    await brief()
      .locator('[data-version="3"] [data-role="needs-review"]')
      .getByText("Needs review", { exact: true })
      .count(),
    0,
    "the new head starts clean",
  );

  await brief()
    .locator('[data-version="3"]')
    .getByRole("button", { name: /open snapshot 3/i })
    .click();
  const detailPanel = brief().locator('[data-role="snapshot-detail"]');
  await detailPanel.waitFor();
  assert.equal(
    (
      (await detailPanel.locator('[data-role="snapshot-direction"]').textContent()) ??
      ""
    ).trim(),
    "Freeze this direction",
  );
  assert.deepEqual(
    await detailPanel
      .locator('[data-role="snapshot-evidence"] > li')
      .evaluateAll((els) =>
        els.map((el) => ({
          claim: el.querySelector('[data-part="claim"]')?.textContent ?? "",
          citation:
            el.querySelector('[data-role="citation"]')?.textContent ?? "",
        })),
      ),
    [
      {
        claim: "First verified claim",
        citation: "https://example.org/first",
      },
      {
        claim: "Second verified claim",
        citation: "Author, Field study 2021",
      },
    ],
  );

  // The live preview and counts stay as confirmed.
  assert.deepEqual(
    await brief()
      .locator('[data-role="brief-verified"] > li')
      .evaluateAll((els) =>
        els.map((el) => el.querySelector('[data-part="claim"]')?.textContent),
      ),
    ["First verified claim", "Second verified claim"],
  );
  assert.equal(
    (await brief().locator('[data-role="open-count"]').textContent()).trim(),
    "1",
  );
  assert.equal(
    (await brief().locator('[data-role="disputed-count"]').textContent()).trim(),
    "2",
  );
});

// --- AC-9: the next freeze uses the latest returned token ------------------

test("AC-9: a subsequent explicit freeze sends the latest returned token", async (t) => {
  const topic = post(1, "Token chain");
  const items = [
    evidence("c1", "Verified claim", "https://example.org/source"),
  ];
  const first = historyEntry(
    snapshot(topic.id, 1, "First freeze", items),
    false,
  );
  const second = historyEntry(
    snapshot(topic.id, 2, "Second freeze", items),
    false,
  );
  let attempts = 0;
  const { brief, openBrief, button, page, requests } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: briefView({ verified: items }) },
    intercept: async ({ route, request, url }) => {
      if (request.method() === "POST" && url.pathname === briefPath(topic.id)) {
        attempts += 1;
        await route.fulfill(
          ok(
            briefView({
              previewToken: attempts === 1 ? token2 : token3,
              verified: items,
              history: attempts === 1 ? [first] : [first, second],
            }),
            201,
          ),
        );
        return true;
      }
      return false;
    },
  });

  await openBrief(topic.id);
  await brief().getByText("Verified claim", { exact: true }).waitFor();
  await page.getByLabel("Direction").fill("First freeze");
  await button("Confirm brief").click();
  await waitForText(brief().locator('[data-role="brief-label"]'), "Snapshot 1");

  await page.getByLabel("Direction").fill("Second freeze");
  await button("Confirm brief").click();
  await waitForText(brief().locator('[data-role="brief-label"]'), "Snapshot 2");

  const posts = writes(requests, topic.id);
  assert.equal(posts.length, 2, "each explicit freeze is its own write");
  assert.deepEqual(
    posts.map((entry) => captured(entry).previewToken),
    [token, token2],
    "the second freeze sends the returned token",
  );
  assert.deepEqual(
    posts.map((entry) => captured(entry).direction),
    ["First freeze", "Second freeze"],
  );
  assert.deepEqual(await versions(brief()), ["2", "1"]);
});

// --- AC-10: a 409 keeps the draft and requires a reload --------------------

test("AC-10: a 409 retains the draft and requires reloading evidence before a fresh explicit freeze", async (t) => {
  const topic = post(1, "Conflict topic");
  const items = [
    evidence("c1", "Verified claim", "https://example.org/source"),
  ];
  const refreshed = briefView({
    previewToken: token2,
    verified: [
      ...items,
      evidence("c2", "Late verified claim", "https://example.org/late"),
    ],
  });
  const created = snapshot(topic.id, 1, "Second try", items);
  let attempts = 0;
  const { brief, openBrief, button, page, requests, fixture } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: briefView({ verified: items }) },
    intercept: async ({ route, request, url }) => {
      if (request.method() === "POST" && url.pathname === briefPath(topic.id)) {
        attempts += 1;
        if (attempts === 1) {
          await route.fulfill(httpError(409));
          return true;
        }
        await route.fulfill(
          ok(
            briefView({
              previewToken: token3,
              verified: refreshed.verified,
              history: [historyEntry(created, false)],
            }),
            201,
          ),
        );
        return true;
      }
      return false;
    },
  });

  await openBrief(topic.id);
  await brief().getByText("Verified claim", { exact: true }).waitFor();
  await page.getByLabel("Direction").fill("Keep this direction");
  await button("Confirm brief").click();
  const message = brief().locator('[data-role="freeze-message"]');
  await message.waitFor();
  assert.match(
    ((await message.textContent()) ?? "").trim(),
    /reload/i,
    "the conflict explains that a reload is required",
  );
  assert.equal(
    await page.getByLabel("Direction").inputValue(),
    "Keep this direction",
    "the draft is retained after the conflict",
  );
  assert.equal(
    await brief().locator('[data-role="brief-history"] > li').count(),
    0,
    "no snapshot was created",
  );
  assert.equal(writes(requests, topic.id).length, 1);

  // Trying again without reloading the evidence writes nothing.
  await button("Confirm brief").click();
  await page.waitForTimeout(200);
  assert.equal(
    writes(requests, topic.id).length,
    1,
    "a manual evidence reload is required first",
  );

  const before = reads(requests, topic.id).length;
  fixture.setBrief(topic.id, refreshed);
  await brief()
    .getByRole("button", { name: "Reload evidence", exact: true })
    .click();
  await brief().getByText("Late verified claim", { exact: true }).waitFor();
  assert.equal(reads(requests, topic.id).length, before + 1);
  assert.equal(
    await brief().locator('[data-role="freeze-message"]').count(),
    0,
    "the recovery guidance clears once the preview is reloaded",
  );

  await button("Confirm brief").click();
  await waitForText(brief().locator('[data-role="brief-label"]'), "Snapshot 1");
  const posts = writes(requests, topic.id);
  assert.equal(posts.length, 2, "the fresh explicit freeze is a new write");
  assert.equal(
    captured(posts[1]).previewToken,
    token2,
    "the reloaded token is sent",
  );
  assert.equal(captured(posts[1]).direction, "Keep this direction");
});

// --- AC-11: a rejected write preserves the confirmed view and guidance -----

for (const status of [409, 503]) {
  test(`AC-11: a ${status} rejection preserves the confirmed view, history and typed direction with recovery guidance`, async (t) => {
    const topic = post(1, `Rejected ${status}`);
    const items = [
      evidence("c1", "Confirmed claim", "https://example.org/confirmed"),
    ];
    const view = briefView({
      verified: items,
      openCount: 3,
      disputedCount: 2,
      history: [
        historyEntry(snapshot(topic.id, 2, "Second frozen", items), false),
        historyEntry(snapshot(topic.id, 1, "First frozen", items), true),
      ],
    });
    const { brief, openBrief, button, page, requests } = await studio(t, {
      active: [topic],
      briefs: { [topic.id]: view },
      intercept: async ({ route, request, url }) => {
        if (
          request.method() === "POST" &&
          url.pathname === briefPath(topic.id)
        ) {
          await route.fulfill(httpError(status));
          return true;
        }
        return false;
      },
    });

    await openBrief(topic.id);
    await brief().getByText("Confirmed claim", { exact: true }).waitFor();
    await page.getByLabel("Direction").fill("Typed before the failure");
    await button("Confirm brief").click();
    const message = brief().locator('[data-role="freeze-message"]');
    await message.waitFor();
    assert.match(
      ((await message.textContent()) ?? "").trim(),
      /reload/i,
      "recovery guidance is visible",
    );

    assert.equal(
      await page.getByLabel("Direction").inputValue(),
      "Typed before the failure",
      "the typed direction is preserved",
    );
    assert.equal(
      await brief().getByText("Confirmed claim", { exact: true }).count(),
      1,
      "the confirmed preview is preserved",
    );
    assert.deepEqual(await versions(brief()), ["2", "1"]);
    assert.equal(
      await brief().locator('[data-role="needs-review"]').count(),
      1,
      "the historical review flag is preserved",
    );
    assert.equal(
      (await brief().locator('[data-role="open-count"]').textContent()).trim(),
      "3",
    );
    assert.equal(
      (
        await brief().locator('[data-role="disputed-count"]').textContent()
      ).trim(),
      "2",
    );
    assert.equal(
      (
        await brief().locator('[data-role="brief-label"]').textContent()
      ).trim(),
      "Snapshot 2",
      "no new head is claimed",
    );
    assert.equal(writes(requests, topic.id).length, 1);
  });
}

// --- AC-12: a lost response needs a manual reload, never a replay ----------

test("AC-12: a lost response followed by a manual reload shows the committed snapshot once without replaying the POST", async (t) => {
  const topic = post(1, "Lost response");
  const items = [
    evidence("c1", "Confirmed claim", "https://example.org/confirmed"),
  ];
  const committed = snapshot(
    topic.id,
    1,
    "Committed despite the lost response",
    items,
  );
  const { brief, openBrief, button, page, requests, fixture } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: briefView({ verified: items }) },
    intercept: async ({ route, request, url }) => {
      if (request.method() === "POST" && url.pathname === briefPath(topic.id)) {
        // The server committed the snapshot but the response never arrives.
        fixture.setBrief(
          topic.id,
          briefView({
            previewToken: token2,
            verified: items,
            history: [historyEntry(committed, false)],
          }),
        );
        await route.abort("failed");
        return true;
      }
      return false;
    },
  });

  await openBrief(topic.id);
  await brief().getByText("Confirmed claim", { exact: true }).waitFor();
  await page.getByLabel("Direction").fill("Keep me through the loss");
  await button("Confirm brief").click();
  const message = brief().locator('[data-role="freeze-message"]');
  await message.waitFor();
  assert.match(
    ((await message.textContent()) ?? "").trim(),
    /lost|may have saved/i,
    "the lost response is explained",
  );
  assert.equal(writes(requests, topic.id).length, 1, "the POST is sent once");
  assert.equal(
    await page.getByLabel("Direction").inputValue(),
    "Keep me through the loss",
    "the draft survives the transport failure",
  );
  assert.equal(
    await brief().locator('[data-role="brief-history"] > li').count(),
    0,
    "a lost response cannot confirm a snapshot",
  );

  // Requiring the reload keeps a lost response from creating a duplicate.
  await button("Confirm brief").click();
  await page.waitForTimeout(200);
  assert.equal(
    writes(requests, topic.id).length,
    1,
    "another freeze requires the reload",
  );

  await brief()
    .getByRole("button", { name: "Reload evidence", exact: true })
    .click();
  await brief().locator('[data-role="brief-history"] > li').first().waitFor();
  assert.deepEqual(await versions(brief()), ["1"]);
  assert.equal(
    await brief().locator('[data-version="1"]').count(),
    1,
    "the committed snapshot appears exactly once",
  );
  await brief()
    .locator('[data-version="1"]')
    .getByRole("button", { name: /open snapshot 1/i })
    .click();
  assert.equal(
    (
      (await brief()
        .locator('[data-role="snapshot-direction"]')
        .textContent()) ?? ""
    ).trim(),
    "Committed despite the lost response",
  );
  assert.equal(
    writes(requests, topic.id).length,
    1,
    "the POST is never replayed",
  );
  assert.equal(
    await page.getByLabel("Direction").inputValue(),
    "Keep me through the loss",
    "the reload does not clear the draft",
  );
});

// --- AC-13: a late freeze response cannot reach another session ------------

test("AC-13: a late freeze response after changing the topic cannot replace the destination history or draft", async (t) => {
  const source = post(1, "Source topic");
  const destination = post(2, "Destination topic");
  const sourceItems = [
    evidence("c1", "Source claim", "https://example.org/source"),
  ];
  const destinationItems = [
    evidence("c2", "Destination claim", "https://example.org/destination"),
  ];
  const late = snapshot(source.id, 1, "Late frozen direction", sourceItems);
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  try {
    const { brief, openBrief, button, detail, page, requests } = await studio(
      t,
      {
        active: [source, destination],
        briefs: {
          [source.id]: briefView({ verified: sourceItems }),
          [destination.id]: briefView({
            verified: destinationItems,
            history: [
              historyEntry(
                snapshot(
                  destination.id,
                  1,
                  "Destination frozen direction",
                  destinationItems,
                ),
                false,
              ),
            ],
          }),
        },
        intercept: async ({ route, request, url }) => {
          if (
            request.method() === "POST" &&
            url.pathname === briefPath(source.id)
          ) {
            started.resolve();
            await gate.promise;
            await route.fulfill(
              ok(
                briefView({
                  previewToken: token2,
                  verified: sourceItems,
                  history: [historyEntry(late, false)],
                }),
                201,
              ),
            );
            return true;
          }
          return false;
        },
      },
    );

    await openBrief(source.id);
    await brief().getByText("Source claim", { exact: true }).waitFor();
    await page.getByLabel("Direction").fill("Unsaved source direction");
    await button("Confirm brief").click();
    await started.promise;

    page.once("dialog", d=>d.accept());
    await button("Back to Topics").click();
    await detail().waitFor({ state: "hidden" });
    await openBrief(destination.id);
    await brief().getByText("Destination claim", { exact: true }).waitFor();
    await waitForInput(page, "Direction", "Destination frozen direction");

    gate.resolve();
    await page.waitForTimeout(300);
    assert.equal(
      await page.getByLabel("Direction").inputValue(),
      "Destination frozen direction",
      "the destination draft is untouched",
    );
    assert.deepEqual(await versions(brief()), ["1"]);
    assert.equal(
      await brief().getByText("Late frozen direction", { exact: true }).count(),
      0,
      "the late snapshot is not shown",
    );
    assert.equal(
      await brief().getByText("Source claim", { exact: true }).count(),
      0,
      "the source evidence is not shown",
    );
    assert.equal(
      writes(requests, source.id).length,
      1,
      "the source freeze was sent exactly once",
    );
    assert.equal(
      writes(requests, destination.id).length,
      0,
      "nothing is written for the destination topic",
    );
  } finally {
    gate.resolve();
  }
});

test("AC-13: a late freeze response after closing and reopening the same topic cannot replace its history or draft", async (t) => {
  const topic = post(1, "Reopened topic");
  const items = [
    evidence("c1", "Verified claim", "https://example.org/source"),
  ];
  const earlier = historyEntry(
    snapshot(topic.id, 1, "First frozen direction", items),
    false,
  );
  const late = snapshot(topic.id, 2, "Late frozen direction", items);
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  try {
    const { brief, openBrief, button, detail, page, requests } = await studio(
      t,
      {
        active: [topic],
        briefs: {
          [topic.id]: briefView({ verified: items, history: [earlier] }),
        },
        intercept: async ({ route, request, url }) => {
          if (
            request.method() === "POST" &&
            url.pathname === briefPath(topic.id)
          ) {
            started.resolve();
            await gate.promise;
            await route.fulfill(
              ok(
                briefView({
                  previewToken: token2,
                  verified: items,
                  history: [earlier, historyEntry(late, false)],
                }),
                201,
              ),
            );
            return true;
          }
          return false;
        },
      },
    );

    await openBrief(topic.id);
    await brief().getByText("Verified claim", { exact: true }).waitFor();
    await waitForInput(page, "Direction", "First frozen direction");
    await page.getByLabel("Direction").fill("Unsaved direction");
    await button("Confirm brief").click();
    await started.promise;

    page.once("dialog", d=>d.accept());
    await button("Back to Topics").click();
    await detail().waitFor({ state: "hidden" });
    await openBrief(topic.id);
    await brief().getByText("Verified claim", { exact: true }).waitFor();
    await waitForInput(page, "Direction", "First frozen direction");

    gate.resolve();
    await page.waitForTimeout(300);
    assert.equal(
      await page.getByLabel("Direction").inputValue(),
      "First frozen direction",
      "the reopened draft is not replaced",
    );
    assert.deepEqual(await versions(brief()), ["1"]);
    assert.equal(
      await brief().getByText("Late frozen direction", { exact: true }).count(),
      0,
      "the late snapshot is not shown",
    );
    assert.equal(
      reads(requests, topic.id).length,
      2,
      "the reopened session loaded fresh server data",
    );
    assert.equal(writes(requests, topic.id).length, 1);
  } finally {
    gate.resolve();
  }
});

// --- AC-14: keyboard entry, freeze and inspection at 360 and 1280 ----------

for (const width of [360, 1280]) {
  test(`AC-14: at ${width}px a keyboard user can enter a direction, freeze and inspect the saved version with visible focus`, async (t) => {
    const topic = post(1, `Keyboard ${width}`);
    const items = [
      evidence("c1", "Verified claim", "https://example.org/source"),
    ];
    const earlier = historyEntry(
      snapshot(topic.id, 1, "First frozen direction", items),
      false,
    );
    const created = historyEntry(
      snapshot(topic.id, 2, "Keyboard direction", items),
      false,
    );
    const { brief, openBrief, detail, page, requests } = await studio(t, {
      width,
      active: [topic],
      briefs: {
        [topic.id]: briefView({ verified: items, history: [earlier] }),
      },
      intercept: async ({ route, request, url }) => {
        if (
          request.method() === "POST" &&
          url.pathname === briefPath(topic.id)
        ) {
          await route.fulfill(
            ok(
              briefView({
                previewToken: token2,
                verified: items,
                history: [earlier, created],
              }),
              201,
            ),
          );
          return true;
        }
        return false;
      },
    });

    await openBrief(topic.id);
    await brief().getByText("Verified claim", { exact: true }).waitFor();
    await waitForInput(page, "Direction", "First frozen direction");

    // Keyboard entry into the Direction field shows a visible focus ring.
    const field = page.getByLabel("Direction");
    await field.focus();
    const fieldInfo = await focused(page);
    assert.equal(fieldInfo?.tag, "TEXTAREA", "Direction has focus");
    assertFocusRing(fieldInfo, "Direction");
    await field.selectText();
    await page.keyboard.type("Keyboard direction");

    // Tab reaches the freeze control, which also shows its focus ring.
    await page.keyboard.press("Tab");
    const freezeControl = await focused(page);
    assert.equal(freezeControl?.text, "Confirm brief", "Tab reaches the freeze control");
    assertFocusRing(freezeControl, "Confirm brief");
    await page.keyboard.press("Enter");
    await waitForText(brief().locator('[data-role="brief-label"]'), "Snapshot 2");
    const afterFreeze = await focused(page);
    assert.equal(afterFreeze?.text, "Confirm brief", "focus stays on the freeze control");
    assertFocusRing(afterFreeze, "Freeze brief after freezing");

    // Tab to the saved version and open it with the keyboard.
    const target = await tabTo(page, (info) => info?.text === "Open snapshot 2");
    assert.ok(target, "the saved version is reachable with Tab");
    assertFocusRing(target, "Open snapshot 2");
    await page.keyboard.press("Enter");
    const detailPanel = brief().locator('[data-role="snapshot-detail"]');
    await detailPanel.waitFor();
    assert.equal(
      (
        (await detailPanel.locator('[data-role="snapshot-direction"]').textContent()) ??
        ""
      ).trim(),
      "Keyboard direction",
    );
    assertFocusRing(await focused(page), "focus while inspecting the version");

    // The whole flow fits the width without horizontal overflow.
    const dialog = await detail().evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    assert.ok(
      dialog.scrollWidth <= dialog.clientWidth,
      `dialog scroll width ${dialog.scrollWidth} exceeds ${dialog.clientWidth} at ${width}px`,
    );
    const region = await brief().evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    assert.ok(
      region.scrollWidth <= region.clientWidth,
      `brief scroll width ${region.scrollWidth} exceeds ${region.clientWidth} at ${width}px`,
    );
    assert.equal(writes(requests, topic.id).length, 1);
  });
}
