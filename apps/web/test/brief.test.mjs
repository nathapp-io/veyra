import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  studioBase,
  briefView,
  historyEntry,
  snapshot,
  evidence,
  post,
  video,
  both,
  ok,
  httpError,
} from "./brief-browser.mjs";

const briefRequests = (requests, topicId) =>
  requests.filter((entry) => entry.path === `/api/topics/${topicId}/brief`);
const writes = (requests, topicId) =>
  briefRequests(requests, topicId).filter((entry) => entry.method === "POST");

// --- AC-2: opening Brief fetches the topic's own brief ---------------------

test("AC-2: opening Brief from active and archived detail fetches the topic's brief for Post, Video and Both", async (t) => {
  const active = [
    post(1, "Active post"),
    video(2, "Active video", "Simple"),
    both(3, "Active both", "Documentary"),
  ];
  const archived = [
    post(4, "Archived post"),
    video(5, "Archived video", "Color"),
    both(6, "Archived both", "Simple"),
  ];
  const briefs = {};
  for (const [index, topic] of [...active, ...archived].entries()) {
    briefs[topic.id] = briefView({
      verified: [
        evidence(
          `claim-${index}`,
          `Evidence for ${topic.title}`,
          `https://example.org/source/${index}`,
        ),
      ],
    });
  }
  const { page, button, detail, brief, openBrief, showCollection, requests } =
    await studio(t, { active, archived, briefs });

  await page.locator(`[data-topic-id="${active[0].id}"]`).waitFor();
  for (const topic of active) {
    const before = requests.filter((entry) =>
      entry.path.endsWith("/brief"),
    ).length;
    await openBrief(topic.id);
    await brief()
      .getByText(`Evidence for ${topic.title}`, { exact: true })
      .waitFor();
    assert.equal(
      requests.filter((entry) => entry.path.endsWith("/brief")).length,
      before + 1,
      `only ${topic.title} requested a brief for this opening`,
    );
    assert.deepEqual(briefRequests(requests, topic.id), [
      { method: "GET", path: `/api/topics/${topic.id}/brief`, body: null },
    ]);
    await button("Back to Topics").click();
    await detail().waitFor({ state: "hidden" });
  }

  await showCollection("Archive");
  await page.locator(`[data-topic-id="${archived[0].id}"]`).waitFor();
  for (const topic of archived) {
    const before = requests.filter((entry) =>
      entry.path.endsWith("/brief"),
    ).length;
    await openBrief(topic.id);
    await brief()
      .getByText(`Evidence for ${topic.title}`, { exact: true })
      .waitFor();
    assert.equal(
      requests.filter((entry) => entry.path.endsWith("/brief")).length,
      before + 1,
      `only ${topic.title} requested a brief for this opening`,
    );
    assert.deepEqual(briefRequests(requests, topic.id), [
      { method: "GET", path: `/api/topics/${topic.id}/brief`, body: null },
    ]);
    await button("Back to Archive").click();
    await detail().waitFor({ state: "hidden" });
  }
});

// --- AC-3: an empty result shows a draft state and guidance ----------------

test("AC-3: an empty brief shows a draft state and guidance to verify a claim in Research", async (t) => {
  const topic = post(1, "Empty brief");
  const { brief, openBrief } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: briefView() },
  });
  await openBrief(topic.id);
  assert.equal(
    (await brief().locator('[data-role="brief-label"]').textContent()).trim(),
    "Draft",
  );
  const guidance = brief().locator('[data-role="brief-guidance"]');
  await guidance.waitFor();
  assert.match(await guidance.textContent(), /verify a claim in research/i);
  assert.equal(await brief().locator('[data-role="brief-verified"]').count(), 0);
  await brief().getByText("No confirmed briefs yet.", { exact: true }).waitFor();
  assert.equal(
    await brief().locator('[data-role="brief-history"] > li').count(),
    0,
  );
});

// --- AC-4: preview order, citations and separate counts --------------------

test("AC-4: the preview renders verified claims in order with citations and separate open and disputed counts", async (t) => {
  const topic = post(1, "Preview");
  const view = briefView({
    verified: [
      evidence("c1", "WebP saves about 40%", "https://example.org/webp-study"),
      evidence(
        "c2",
        "Quality stays close",
        "Author, Field study 2021",
        "citation",
      ),
      evidence("c3", "Third verified statement", "https://example.org/third"),
    ],
    openCount: 2,
    disputedCount: 1,
  });
  const { brief, openBrief } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: view },
  });
  await openBrief(topic.id);
  const rows = brief().locator('[data-role="brief-verified"] > li');
  await rows.first().waitFor();
  assert.deepEqual(
    await rows.evaluateAll((els) =>
      els.map((el) => ({
        claim: el.querySelector('[data-part="claim"]')?.textContent ?? "",
        citation: el.querySelector('[data-role="citation"]')?.textContent ?? "",
      })),
    ),
    [
      {
        claim: "WebP saves about 40%",
        citation: "https://example.org/webp-study",
      },
      {
        claim: "Quality stays close",
        citation: "Author, Field study 2021",
      },
      {
        claim: "Third verified statement",
        citation: "https://example.org/third",
      },
    ],
  );
  assert.equal(
    (await brief().locator('[data-role="open-count"]').textContent()).trim(),
    "2",
  );
  assert.equal(
    (await brief().locator('[data-role="disputed-count"]').textContent()).trim(),
    "1",
  );
});

// --- AC-5: newest-first history with per-snapshot Needs review -------------

test("AC-5: history lists snapshots newest first and marks only affected versions with Needs review", async (t) => {
  const topic = both(1, "History");
  const items = [evidence("c1", "Claim", "https://example.org/source")];
  const view = briefView({
    verified: items,
    history: [
      historyEntry(snapshot(topic.id, 1, "First direction", items), true),
      historyEntry(snapshot(topic.id, 3, "Third direction", items), false),
      historyEntry(snapshot(topic.id, 2, "Second direction", items), true),
    ],
  });
  const { brief, openBrief } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: view },
  });
  await openBrief(topic.id);
  const entries = brief().locator('[data-role="brief-history"] > li');
  await entries.first().waitFor();
  assert.deepEqual(
    await entries.evaluateAll((els) => els.map((el) => el.dataset.version)),
    ["3", "2", "1"],
  );
  for (const version of ["3", "2", "1"]) {
    const entry = brief().locator(`[data-version="${version}"]`);
    const flagged = entry.locator('[data-role="needs-review"]');
    if (version === "3") {
      assert.equal(await flagged.count(), 0, "version 3 starts clean");
    } else {
      assert.equal(await flagged.count(), 1, `version ${version} is flagged`);
      assert.equal(
        await flagged.getByText("Needs review", { exact: true }).isVisible(),
        true,
        `version ${version} shows the label`,
      );
    }
  }
});

// --- AC-6: inspecting an older snapshot stays read-only --------------------

test("AC-6: opening an older snapshot shows its own read-only direction and citations while the live preview stays", async (t) => {
  const topic = post(1, "Inspect");
  const live = [
    evidence("c-live", "Currently verified claim", "https://example.org/live"),
  ];
  const older = [
    evidence("c-old", "Originally verified claim", "Author, 2019", "citation"),
  ];
  const view = briefView({
    verified: live,
    openCount: 1,
    disputedCount: 2,
    history: [
      historyEntry(snapshot(topic.id, 2, "Latest frozen direction", live), false),
      historyEntry(
        snapshot(topic.id, 1, "Original frozen direction", older),
        true,
      ),
    ],
  });
  const { brief, openBrief, page } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: view },
  });
  await openBrief(topic.id);
  await page.getByLabel("Direction").fill("Draft direction for the next freeze");
  await brief()
    .locator('[data-version="1"]')
    .getByRole("button", { name: /open snapshot 1/i })
    .click();
  const inspected = brief().locator('[data-role="snapshot-detail"]');
  await inspected.waitFor();
  assert.equal(
    (await inspected.locator('[data-role="snapshot-direction"]').textContent()).trim(),
    "Original frozen direction",
  );
  const snapshotText = await inspected.textContent();
  assert.match(snapshotText, /Originally verified claim/);
  assert.match(snapshotText, /Author, 2019/);
  assert.doesNotMatch(snapshotText, /Currently verified claim/);
  assert.doesNotMatch(snapshotText, /Latest frozen direction/);
  assert.equal(
    await inspected.locator("input, textarea, select").count(),
    0,
    "the inspected snapshot is read-only",
  );

  // The live preview, counts and unsaved direction are untouched.
  const liveText = await brief()
    .locator('[data-role="brief-verified"]')
    .textContent();
  assert.match(liveText, /Currently verified claim/);
  assert.doesNotMatch(liveText, /Originally verified claim/);
  assert.equal(
    (await brief().locator('[data-role="open-count"]').textContent()).trim(),
    "1",
  );
  assert.equal(
    (await brief().locator('[data-role="disputed-count"]').textContent()).trim(),
    "2",
  );
  assert.equal(
    await page.getByLabel("Direction").inputValue(),
    "Draft direction for the next freeze",
  );
  await brief()
    .getByRole("button", { name: "Close snapshot", exact: true })
    .click();
  await page.waitForFunction(
    () => document.activeElement?.textContent?.trim() === "Open snapshot 1",
  );
});

// --- AC-7: URL and markup fixtures stay inert ------------------------------

test("AC-7: URL and markup fixtures render as inert text with no navigation or external requests", async (t) => {
  const topic = post(1, "Inert fixtures");
  const sourceUrl = "https://example.org/pixel.png?track=1";
  const markup = '<img src="https://example.org/boom.png" onerror="window.__pwned=1">';
  const direction = '<a href="https://example.org/navigate">open</a>';
  const view = briefView({
    verified: [
      evidence("c1", `Markup ${markup}`, sourceUrl),
      evidence(
        "c2",
        'Link <a href="https://example.org/navigate">click</a>',
        "https://example.org/second",
        "citation",
      ),
    ],
    openCount: 1,
    disputedCount: 0,
    history: [
      historyEntry(snapshot(topic.id, 1, direction, [evidence("c1", markup, sourceUrl)]), false),
    ],
  });
  const { brief, openBrief, network, button, page } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: view },
  });
  const origin = new URL(studioBase()).origin;
  await openBrief(topic.id);
  await page.getByText(`Markup ${markup}`, { exact: true }).waitFor();
  assert.equal(
    await page.getByText(`Markup ${markup}`, { exact: true }).count(),
    1,
  );
  assert.equal(await page.getByText(sourceUrl, { exact: true }).count(), 1);
  assert.equal(
    await page
      .getByText('Link <a href="https://example.org/navigate">click</a>', {
        exact: true,
      })
      .count(),
    1,
  );
  await page.getByLabel("Direction").fill(direction);
  await brief()
    .locator('[data-version="1"]')
    .getByRole("button", { name: /open snapshot 1/i })
    .click();
  await brief().locator('[data-role="snapshot-detail"]').waitFor();
  assert.equal(
    await brief()
      .locator('[data-role="snapshot-detail"]')
      .getByText(direction, { exact: true })
      .count(),
    1,
  );
  assert.equal(await brief().locator("a, img, iframe, object, embed").count(), 0);
  assert.equal(await brief().locator("[href], [src]").count(), 0);
  assert.equal(await page.getByLabel("Direction").inputValue(), direction);
  await page.waitForTimeout(250);
  assert.deepEqual(
    network.filter((href) => !href.startsWith(origin)),
    [],
    "no external request was made",
  );
  assert.equal(page.url(), `${studioBase()}/?topic=${topic.id}&section=brief`);
  assert.equal(await page.evaluate(() => window.__pwned ?? null), null);
});

// --- AC-8: Check sources round trip ---------------------------------------

test("AC-8: Check sources opens the same topic's Research and returning to Brief requests a fresh preview", async (t) => {
  const topic = post(1, "Round trip");
  const other = post(2, "Another topic");
  const first = briefView({
    verified: [
      evidence("c1", "Initial preview claim", "https://example.org/first"),
    ],
  });
  const refreshed = briefView({
    verified: [
      evidence("c1", "Initial preview claim", "https://example.org/first"),
      evidence("c2", "Newly verified claim", "https://example.org/second"),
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
    active: [topic, other],
    briefs: { [topic.id]: first, [other.id]: briefView() },
    research: { [topic.id]: research },
  });
  await openBrief(topic.id);
  await page.getByLabel("Direction").fill("Keep this unsaved direction");
  await brief()
    .getByText("Initial preview claim", { exact: true })
    .waitFor();
  assert.equal(briefRequests(requests, topic.id).length, 1);

  // The overview read research too on the way here. Count the panel's reads.
  const overviewReads = requests.filter(
    (entry) => entry.path === `/api/topics/${topic.id}/research`,
  ).length;
  await button("Check sources").click();
  const panel = page.getByRole("region", {
    name: "Topic research",
    exact: true,
  });
  await panel.waitFor();
  await panel.getByText("Newly verified claim", { exact: true }).waitFor();
  assert.equal(
    ((await panel.locator("li").first().textContent()) ?? "").trim(),
    "Field notes",
  );
  assert.equal(
    requests.filter(
      (entry) => entry.path === `/api/topics/${topic.id}/research`,
    ).length - overviewReads,
    1,
  );
  assert.equal(
    requests.filter(
      (entry) => entry.path.endsWith("/research") && entry.path !== `/api/topics/${topic.id}/research`,
    ).length,
    0,
    "Research is opened for the same topic",
  );
  assert.equal(briefRequests(requests, topic.id).length, 1);

  fixture.setBrief(topic.id, refreshed);
  await panel.getByRole("button", { name: "Back to brief", exact: true }).click();
  await brief().waitFor();
  await brief().getByText("Newly verified claim", { exact: true }).waitFor();
  assert.equal(briefRequests(requests, topic.id).length, 2);
  assert.equal(
    briefRequests(requests, topic.id).at(-1).method,
    "GET",
  );
  assert.equal(
    await page.getByLabel("Direction").inputValue(),
    "Keep this unsaved direction",
  );
});

// --- AC-13: a Research round trip whose returning refresh fails ------------

test("AC-13: a Research round trip whose returning refresh fails keeps the confirmed preview, counts, history and draft", async (t) => {
  const topic = post(1, "Round trip failure");
  const items = [
    evidence("c1", "Confirmed claim", "https://example.org/confirmed"),
  ];
  const confirmed = briefView({
    verified: items,
    openCount: 3,
    disputedCount: 2,
    history: [
      historyEntry(snapshot(topic.id, 2, "Second frozen", items), false),
      historyEntry(snapshot(topic.id, 1, "First frozen", items), true),
    ],
  });
  const refreshed = briefView({
    previewToken: "b".repeat(64),
    verified: [
      ...items,
      evidence("c2", "Newly verified claim", "https://example.org/second"),
    ],
    openCount: 3,
    disputedCount: 2,
    history: confirmed.history,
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
  const draft = "Keep this direction across Research";
  let failRefresh = false;
  const created = snapshot(topic.id, 3, draft, refreshed.verified);
  const { brief, openBrief, button, page, fixture, requests } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: confirmed },
    research: { [topic.id]: research },
    intercept: async ({ route, request, url }) => {
      if (
        failRefresh &&
        request.method() === "GET" &&
        url.pathname === `/api/topics/${topic.id}/brief`
      ) {
        await route.fulfill(httpError(503));
        return true;
      }
      if (
        request.method() === "POST" &&
        url.pathname === `/api/topics/${topic.id}/brief`
      ) {
        await route.fulfill(
          ok(
            briefView({
              previewToken: "c".repeat(64),
              verified: refreshed.verified,
              openCount: 3,
              disputedCount: 2,
              history: [historyEntry(created, false), ...confirmed.history],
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
  await brief().getByText("Confirmed claim", { exact: true }).waitFor();
  await page.getByLabel("Direction").fill(draft);
  assert.equal(briefRequests(requests, topic.id).length, 1);

  await button("Check sources").click();
  await page.getByRole("region", { name: "Topic research", exact: true }).waitFor();
  failRefresh = true;
  await page
    .getByRole("button", { name: "Back to brief", exact: true })
    .click();
  await brief().waitFor();

  // Returning still asks the server for a fresh preview, and reports the
  // failed refresh instead of replacing the confirmed view.
  const alert = brief().getByRole("alert");
  await alert.waitFor();
  assert.match(await alert.textContent(), /could not refresh/i);
  assert.equal(briefRequests(requests, topic.id).length, 2);
  assert.equal(
    briefRequests(requests, topic.id).at(-1).method,
    "GET",
    "the return refreshed the preview",
  );
  assert.equal(
    await brief().getByText("Confirmed claim", { exact: true }).count(),
    1,
    "the confirmed preview is still shown",
  );
  assert.equal(
    (await brief().locator('[data-role="open-count"]').textContent()).trim(),
    "3",
  );
  assert.equal(
    (await brief().locator('[data-role="disputed-count"]').textContent()).trim(),
    "2",
  );
  assert.deepEqual(
    await brief()
      .locator('[data-role="brief-history"] > li')
      .evaluateAll((els) => els.map((el) => el.dataset.version)),
    ["2", "1"],
  );
  assert.equal(await brief().locator('[data-role="needs-review"]').count(), 1);
  assert.equal(
    await page.getByLabel("Direction").inputValue(),
    draft,
    "the preserved direction stays visible",
  );

  // The unrefreshed preview cannot be frozen: a successful reload is required.
  await button("Confirm brief").click();
  const message = brief().locator('[data-role="freeze-message"]');
  await message.waitFor();
  assert.match(
    ((await message.textContent()) ?? "").trim(),
    /reload/i,
    "the recovery guidance asks for a reload before freezing",
  );
  assert.equal(
    writes(requests, topic.id).length,
    0,
    "no stale preview token is submitted",
  );

  // A successful reload confirms the fresh evidence, keeps the draft and
  // lets a fresh explicit freeze submit the refreshed preview token.
  failRefresh = false;
  fixture.setBrief(topic.id, refreshed);
  await alert.getByRole("button", { name: "Reload", exact: true }).click();
  await brief().getByText("Newly verified claim", { exact: true }).waitFor();
  assert.equal(await brief().locator('[data-role="brief-alert"]').count(), 0);
  assert.equal(
    await page.getByLabel("Direction").inputValue(),
    draft,
    "the reload does not clear the draft",
  );
  assert.equal(writes(requests, topic.id).length, 0, "reloading never writes");

  await button("Confirm brief").click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-role="brief-label"]')
        ?.textContent?.trim() === "Snapshot 3",
  );
  const posts = writes(requests, topic.id);
  assert.equal(posts.length, 1, "the refreshed preview froze once");
  assert.deepEqual(JSON.parse(posts[0].body), {
    direction: draft,
    previewToken: refreshed.previewToken,
  });
});

// --- AC-9: failed initial load and Retry -----------------------------------

test("AC-9: a failed initial brief load shows an alert and Retry loads the same topic", async (t) => {
  const topic = post(1, "Retry topic");
  const view = briefView({
    verified: [
      evidence("c1", "Loaded after retry", "https://example.org/retry"),
    ],
  });
  let attempts = 0;
  const { brief, openBrief, page, requests } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: view },
    intercept: async ({ route, request, url }) => {
      if (
        request.method() === "GET" &&
        url.pathname === `/api/topics/${topic.id}/brief`
      ) {
        attempts += 1;
        if (attempts === 1) {
          await route.fulfill(httpError(503));
          return true;
        }
      }
      return false;
    },
  });
  await openBrief(topic.id);
  const alert = brief().getByRole("alert");
  await alert.waitFor();
  assert.match(await alert.textContent(), /could not load/i);
  assert.equal(await brief().locator('[data-role="brief-verified"]').count(), 0);
  await alert.getByRole("button", { name: "Retry", exact: true }).click();
  await brief().getByText("Loaded after retry", { exact: true }).waitFor();
  assert.equal(await alert.count(), 0);
  assert.deepEqual(
    briefRequests(requests, topic.id).map((entry) => entry.method),
    ["GET", "GET"],
  );
});

// --- AC-10: 404 offers a way back to the topic list ------------------------

test("AC-10: a 404 brief response shows an unavailable message and a way back to the topics", async (t) => {
  const topic = post(1, "Unavailable brief");
  const { brief, openBrief, button, detail, page } = await studio(t, {
    active: [topic],
    briefs: {},
  });
  await openBrief(topic.id);
  const unavailable = brief().locator('[data-role="brief-unavailable"]');
  await unavailable.waitFor();
  assert.match(await unavailable.textContent(), /unavailable/i);
  await unavailable
    .getByRole("button", { name: "Back to topics", exact: true })
    .click();
  await detail().waitFor({ state: "hidden" });
  assert.equal(
    await page.locator(`[data-topic-id="${topic.id}"]`).isVisible(),
    true,
  );
  assert.equal(await brief().count(), 0);
  await button("Topics").waitFor();
});

// --- AC-11: delayed responses cannot replace the latest view ----------------

test("AC-11: a delayed brief response for a previous topic does not replace the current view", async (t) => {
  const slow = post(1, "Slow topic");
  const fast = post(2, "Fast topic");
  const gate = Promise.withResolvers();
  const slowView = briefView({
    verified: [
      evidence("c1", "Stale slow evidence", "https://example.org/slow"),
    ],
  });
  const fastView = briefView({
    verified: [
      evidence("c2", "Fresh fast evidence", "https://example.org/fast"),
    ],
  });
  try {
    const { brief, openTopic, button, detail, page, requests } = await studio(
      t,
      {
        active: [slow, fast],
        briefs: { [slow.id]: slowView, [fast.id]: fastView },
        intercept: async ({ route, request, url }) => {
          if (
            request.method() === "GET" &&
            url.pathname === `/api/topics/${slow.id}/brief`
          ) {
            await gate.promise;
            await route.fulfill(ok(slowView));
            return true;
          }
          return false;
        },
      },
    );
    await openTopic(slow.id);
    await button("Brief").click();
    await brief().waitFor();
    await button("Back to Topics").click();
    await detail().waitFor({ state: "hidden" });

    await openTopic(fast.id);
    await button("Brief").click();
    await brief().getByText("Fresh fast evidence", { exact: true }).waitFor();
    gate.resolve();
    await page.waitForTimeout(200);
    assert.equal(
      await brief().getByText("Fresh fast evidence", { exact: true }).count(),
      1,
    );
    assert.equal(
      await brief().getByText("Stale slow evidence", { exact: true }).count(),
      0,
    );

    // Returning to the topic loads fresh server data again.
    await button("Back to Topics").click();
    await detail().waitFor({ state: "hidden" });
    await openTopic(fast.id);
    await button("Brief").click();
    await brief().getByText("Fresh fast evidence", { exact: true }).waitFor();
    assert.equal(briefRequests(requests, fast.id).length, 2);
  } finally {
    gate.resolve();
  }
});

test("AC-11: reopening the same topic loads fresh data and ignores its delayed earlier response", async (t) => {
  const topic = post(1, "Reopened topic");
  const gate = Promise.withResolvers();
  const first = briefView({
    verified: [
      evidence("c1", "Older session evidence", "https://example.org/old"),
    ],
  });
  const fresh = briefView({
    verified: [
      evidence("c2", "Newer session evidence", "https://example.org/new"),
    ],
  });
  let attempts = 0;
  try {
    const { brief, openTopic, button, detail, page, fixture } = await studio(
      t,
      {
        active: [topic],
        briefs: { [topic.id]: first },
        intercept: async ({ route, request, url }) => {
          if (
            request.method() === "GET" &&
            url.pathname === `/api/topics/${topic.id}/brief`
          ) {
            attempts += 1;
            if (attempts === 1) {
              await gate.promise;
              await route.fulfill(ok(first));
              return true;
            }
          }
          return false;
        },
      },
    );
    await openTopic(topic.id);
    await button("Brief").click();
    await brief().waitFor();
    await button("Back to Topics").click();
    await detail().waitFor({ state: "hidden" });

    fixture.setBrief(topic.id, fresh);
    await openTopic(topic.id);
    await button("Brief").click();
    await brief()
      .getByText("Newer session evidence", { exact: true })
      .waitFor();
    assert.equal(
      await brief().getByText("Older session evidence", { exact: true }).count(),
      0,
    );
    gate.resolve();
    await page.waitForTimeout(200);
    assert.equal(
      await brief().getByText("Newer session evidence", { exact: true }).count(),
      1,
    );
    assert.equal(
      await brief().getByText("Older session evidence", { exact: true }).count(),
      0,
    );
    assert.equal(attempts, 2, "reopening requested fresh server data");
  } finally {
    gate.resolve();
  }
});

// --- AC-12: long content wraps at 360 and 1280 -----------------------------

for (const width of [360, 1280]) {
  test(`AC-12: long directions and citations wrap without horizontal overflow at ${width}px`, async (t) => {
    const topic = post(1, `Wide ${width}`);
    const longUrl = `https://example.org/${"a".repeat(700)}`;
    const longCitation = `Author, ${"b".repeat(700)}`;
    const longDirection = "d".repeat(1200);
    const items = [
      evidence("c1", `A statement ${"e".repeat(900)}`, longUrl),
      evidence("c2", "Another statement", longCitation, "citation"),
    ];
    const view = briefView({
      verified: items,
      openCount: 12,
      disputedCount: 4,
      history: [
        historyEntry(snapshot(topic.id, 2, "Short direction", items), false),
        historyEntry(snapshot(topic.id, 1, longDirection, items), true),
      ],
    });
    const { brief, openBrief, page, detail } = await studio(t, {
      width,
      active: [topic],
      briefs: { [topic.id]: view },
    });
    await openBrief(topic.id);
    await page.getByLabel("Direction").fill(longDirection);
    await brief()
      .locator('[data-version="1"]')
      .getByRole("button", { name: /open snapshot 1/i })
      .click();
    await brief().locator('[data-role="snapshot-detail"]').waitFor();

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
  });
}

// --- AC-13: a failed manual reload keeps the confirmed view ----------------

test("AC-13: a failed manual brief reload preserves the confirmed preview, counts and history", async (t) => {
  const topic = post(1, "Reload failure");
  const items = [evidence("c1", "Confirmed claim", "https://example.org/confirmed")];
  const view = briefView({
    verified: items,
    openCount: 3,
    disputedCount: 2,
    history: [
      historyEntry(snapshot(topic.id, 2, "Second", items), false),
      historyEntry(snapshot(topic.id, 1, "First", items), true),
    ],
  });
  let failReload = false;
  const { brief, openBrief, button, page, requests } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: view },
    intercept: async ({ route, request, url }) => {
      if (
        failReload &&
        request.method() === "GET" &&
        url.pathname === `/api/topics/${topic.id}/brief`
      ) {
        await route.fulfill(httpError(503));
        return true;
      }
      return false;
    },
  });
  await openBrief(topic.id);
  await brief().getByText("Confirmed claim", { exact: true }).waitFor();
  await page.getByLabel("Direction").fill("Keep the draft on failure");
  failReload = true;
  await button("Reload brief").click();
  const alert = brief().getByRole("alert");
  await alert.waitFor();
  assert.match(await alert.textContent(), /could not refresh/i);
  assert.equal(
    await page.getByLabel("Direction").inputValue(),
    "Keep the draft on failure",
  );
  assert.equal(
    await brief().getByText("Confirmed claim", { exact: true }).count(),
    1,
  );
  assert.equal(
    (await brief().locator('[data-role="open-count"]').textContent()).trim(),
    "3",
  );
  assert.equal(
    (await brief().locator('[data-role="disputed-count"]').textContent()).trim(),
    "2",
  );
  assert.deepEqual(
    await brief()
      .locator('[data-role="brief-history"] > li')
      .evaluateAll((els) => els.map((el) => el.dataset.version)),
    ["2", "1"],
  );
  assert.equal(await brief().locator('[data-role="needs-review"]').count(), 1);
  assert.equal(briefRequests(requests, topic.id).length, 2);
});

// --- AC-14: Research stays reachable independently -------------------------

test("AC-14: Research stays reachable directly from topic detail without entering Brief", async (t) => {
  const topic = post(1, "Direct research");
  const research = {
    sources: [{ id: "s1", kind: "url", value: "https://example.org/source" }],
    claims: [
      {
        id: "c1",
        sourceId: "s1",
        text: "Directly reached claim",
        status: "open",
      },
    ],
  };
  const { openTopic, button, detail, page, requests } = await studio(t, {
    active: [topic],
    briefs: { [topic.id]: briefView() },
    research: { [topic.id]: research },
  });
  await openTopic(topic.id);
  assert.equal(
    await detail()
      .getByRole("button", { name: "Brief", exact: true })
      .isVisible(),
    true,
    "Brief sits beside Research in topic detail",
  );
  // The overview reads research for its stages. Count only the panel's reads.
  await page.getByText("1 source, no verified claims").waitFor();
  const overviewReads = requests.filter(
    (entry) => entry.path === `/api/topics/${topic.id}/research`,
  ).length;
  await button("Research").click();
  const panel = page.getByRole("region", {
    name: "Topic research",
    exact: true,
  });
  await panel.waitFor();
  await panel.getByText("Directly reached claim", { exact: true }).waitFor();
  assert.equal(briefRequests(requests, topic.id).length, 0);
  assert.equal(
    requests.filter(
      (entry) => entry.path === `/api/topics/${topic.id}/research`,
    ).length - overviewReads,
    1,
  );
  await panel.getByRole("button", { name: "Back to topic", exact: true }).click();
  await button("Brief").waitFor();
});
