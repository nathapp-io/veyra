// Browser scenarios for US-007: compare motion and choose a visual. The
// saved media library of one Video revision carries the private motion panel:
// it drafts one request for a confirmed still, queues it, shows the saved
// history, compares a ready candidate with its source and selects or restores
// a clip. Requests are answered by a synthetic motion API that behaves like
// the store (replay by request ID, eligibility and choice rules); AC-15
// exercises the built next.config.mjs rewrite against a loopback API on an
// isolated port.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { fileURLToPath } from "node:url";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  studio,
  video,
  both,
  choice,
  ok,
  httpError,
  revisionId,
  revisionEntry,
  revisionView,
  approved,
  settled,
} from "./outputs-browser.mjs";
import { STORYBOARD_PREFIX } from "../app/storyboard.ts";
import nextConfig from "../next.config.mjs";

// --- synthetic fixtures ---------------------------------------------------

const SLOTS = ["Hook", "Setup", "Change", "Result", "Takeaway", "Audio"];
const BEATS = ["Hook", "Setup", "Change", "Result", "Takeaway"];
const REV = revisionId(401);
const OTHER_REV = revisionId(399);
const TOPIC = video(31, "Motion studio");
const WORKFLOW = "wan22-i2v-v1";
const DIRECTION = "Move slowly toward the subject. Keep its shape fixed.";
const GENERATED = "Generated motion";

const assetId = (n) => `55555555-5555-4555-8555-${String(n).padStart(12, "0")}`;
const jobId = (n) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// A 1x1 transparent PNG, so a comparison image decodes instead of erroring.
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
// Only the head of a silent clip is needed: no scenario decodes the media.
const CLIP_BYTES = Buffer.from(
  "00000018667479706d703432000000006d70343269736f6d0000000866726565",
  "hex",
);

const SCENES = [
  { seconds: 4, line: "Why?", caption: "Why", note: "" },
  { seconds: 6, line: "Start.", caption: "Start", note: "" },
  { seconds: 6, line: "Change.", caption: "Change", note: "" },
  { seconds: 7, line: "Result.", caption: "Result", note: "" },
  { seconds: 7, line: "Takeaway.", caption: "Take", note: "" },
];
const boardDocument = (style = "Color") =>
  `${STORYBOARD_PREFIX}${JSON.stringify({ style, scenes: SCENES })}`;

/** One saved Video RevisionView whose head is the example storyboard. */
function videoView(topic, { revision = 401, style = "Color", needsReview = false } = {}) {
  return revisionView(topic.id, "Video", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Video",
        version: 1,
        briefVersion: 1,
        text: boardDocument(style),
        revision,
        snapshot: 1,
        needsReview,
      }),
    ],
    choices: [choice(1)],
  });
}

const still = (n, over = {}) => ({
  id: assetId(n),
  name: `photo${n}.png`,
  mime: "image/png",
  size: 8,
  rights: "Original work",
  ...over,
});
const footage = (n) => ({
  id: assetId(n),
  name: `clip${n}.mp4`,
  mime: "video/mp4",
  size: 2048,
  rights: "Own footage",
});
const audio = (n) => ({
  id: assetId(n),
  name: `speech${n}.wav`,
  mime: "audio/wav",
  size: 1024,
  rights: "Own voice",
});
const generatedClip = (
  n,
  { job = jobId(1), source = assetId(1), beat = "Hook", revision = REV } = {},
) => ({
  id: assetId(n),
  name: "photo1-motion.mp4",
  mime: "video/mp4",
  size: 2048,
  rights: "Original work",
  generated: {
    jobId: job,
    sourceAssetId: source,
    revisionId: revision,
    beat,
    workflow: WORKFLOW,
  },
});

const mediaView = ({ assets = [], slots = {}, revision = REV } = {}) => ({
  revisionId: revision,
  assets,
  slots: Object.fromEntries(SLOTS.map((slot) => [slot, slots[slot] ?? null])),
});

const job = (n, over = {}) => ({
  id: jobId(n),
  revisionId: REV,
  beat: "Hook",
  sourceAssetId: assetId(1),
  direction: DIRECTION,
  seed: 42,
  workflow: WORKFLOW,
  state: "ready",
  assetId: null,
  ...over,
});

// --- the synthetic motion API ---------------------------------------------

const revisionOf = (path) => {
  const parts = path.split("/");
  const index = parts.indexOf("revisions");
  return index === -1 ? null : parts[index + 1];
};

/**
 * Answers the saved media and motion routes of one scenario, keeping just
 * enough of the store's rules that a scenario observes real behavior: a
 * repeated request ID replays its original job, a changed body under it
 * conflicts, one live job per beat and the documented choice compares.
 */
function createMotionApi({ media, jobs = [], revision = REV, nextJob = 500, nextAsset = 600 }) {
  const state = {
    revision,
    view: media,
    jobs: jobs.map((entry) => ({ ...entry })),
    keys: new Map(),
    byRequest: new Map(),
    nextJob,
    nextAsset,
    reply: null,
    requests: [],
    mediaRequests: [],
  };

  const keyOf = (body) =>
    JSON.stringify([body.beat, body.sourceAssetId, body.direction.trim(), body.seed, body.workflow]);

  function queueJob(body, revisionId) {
    const known = state.byRequest.get(body.requestId);
    if (known !== undefined) {
      const existing = state.jobs.find((entry) => entry.id === known);
      if (existing !== undefined && state.keys.get(existing.id) === keyOf(body)) {
        return ok(existing);
      }
      return httpError(409);
    }
    const live = state.jobs.some(
      (entry) =>
        entry.revisionId === revisionId &&
        entry.beat === body.beat &&
        (entry.state === "queued" || entry.state === "running"),
    );
    if (live) return httpError(409);
    const created = {
      id: jobId(state.nextJob),
      revisionId,
      beat: body.beat,
      sourceAssetId: body.sourceAssetId,
      direction: body.direction.trim(),
      seed: body.seed,
      workflow: body.workflow,
      state: "queued",
      assetId: null,
    };
    state.nextJob += 1;
    state.jobs.push(created);
    state.keys.set(created.id, keyOf(body));
    state.byRequest.set(body.requestId, created.id);
    return ok(created);
  }

  function chooseJob(id, body) {
    const target = state.jobs.find((entry) => entry.id === id);
    if (target === undefined) return httpError(404);
    if (target.state !== "ready") return httpError(409);
    const slot = state.view.slots[target.beat] ?? null;
    if (slot === null || slot !== body.expectedAssetId) return httpError(409);
    if (body.action === "use") {
      if (slot !== target.sourceAssetId) return httpError(409);
      if (target.assetId === null) {
        const source = state.view.assets.find((entry) => entry.id === target.sourceAssetId);
        const clip = {
          id: assetId(state.nextAsset),
          name: `${source?.name ?? "still"}-motion.mp4`,
          mime: "video/mp4",
          size: CLIP_BYTES.length,
          rights: source?.rights ?? "Original work",
          generated: {
            jobId: target.id,
            sourceAssetId: target.sourceAssetId,
            revisionId: target.revisionId,
            beat: target.beat,
            workflow: target.workflow,
          },
        };
        state.nextAsset += 1;
        state.view = { ...state.view, assets: [...state.view.assets, clip] };
        target.assetId = clip.id;
      }
      state.view = {
        ...state.view,
        slots: { ...state.view.slots, [target.beat]: target.assetId },
      };
      return ok(state.view);
    }
    if (body.action === "restore") {
      if (target.assetId === null || slot !== target.assetId) return httpError(409);
      state.view = {
        ...state.view,
        slots: { ...state.view.slots, [target.beat]: target.sourceAssetId },
      };
      return ok(state.view);
    }
    return httpError(400);
  }

  /** The default answer of one intercepted media or motion request. */
  function handle(entry) {
    const { method, path, body } = entry;
    if (path.endsWith("/media")) {
      const asked = revisionOf(path) ?? state.view.revisionId;
      if (method === "GET") return ok({ ...state.view, revisionId: asked });
      if (method === "PUT") {
        const payload = JSON.parse(body);
        state.view = {
          ...state.view,
          slots: { ...state.view.slots, [payload.slot]: payload.assetId },
        };
        return ok(state.view);
      }
      return httpError(405);
    }
    if (/\/motion$/.test(path)) {
      const asked = revisionOf(path) ?? state.revision;
      if (method === "GET") {
        return ok({
          revisionId: asked,
          jobs: state.jobs.filter((entry) => entry.revisionId === asked),
        });
      }
      if (method === "POST") return queueJob(JSON.parse(body), asked);
      return httpError(405);
    }
    if (/\/motion\/[^/]+\/source$/.test(path)) {
      return { status: 200, contentType: "image/png", body: PNG_BYTES };
    }
    if (/\/motion\/[^/]+\/clip$/.test(path)) {
      return { status: 200, contentType: "video/mp4", body: CLIP_BYTES };
    }
    if (/\/motion\/[^/]+\/choice$/.test(path)) {
      const id = path.split("/").slice(-2)[0];
      return chooseJob(id, JSON.parse(body));
    }
    return httpError(404);
  }

  async function intercept({ route, request, url }) {
    const path = url.pathname;
    const motion = /\/motion(\/|$)/.test(path);
    const media = path.endsWith("/media");
    if (!motion && !media) return false;
    const entry = {
      method: request.method(),
      path,
      body: request.postData() ?? "",
      headers: request.headers(),
    };
    (motion ? state.requests : state.mediaRequests).push(entry);
    // An override may hold the request open (null), fail the connection
    // ({abort:true}) or answer for itself; undefined falls back to the default.
    let reply = state.reply === null ? undefined : await state.reply(entry, state);
    if (reply === undefined) reply = handle(entry);
    if (reply === null) return true;
    if (reply.abort === true) {
      try {
        await route.abort();
      } catch {
        // The page already abandoned this request.
      }
      return true;
    }
    try {
      await route.fulfill({
        status: reply.status ?? 200,
        contentType: reply.contentType ?? "application/json",
        body: reply.body ?? "",
      });
    } catch {
      // The page already abandoned this request.
    }
    return true;
  }

  Object.assign(state, {
    intercept,
    handle,
    posts: () => state.requests.filter((entry) => entry.method === "POST"),
    motionGets: () =>
      state.requests.filter((entry) => entry.method === "GET" && /\/motion$/.test(entry.path)),
    mediaGets: () =>
      state.mediaRequests.filter((entry) => entry.method === "GET"),
    choicePosts: () =>
      state.requests.filter((entry) => entry.method === "POST" && /\/choice$/.test(entry.path)),
    setJobs(next) {
      state.jobs = next.map((entry) => ({ ...entry }));
    },
  });
  return state;
}

// --- page harness ---------------------------------------------------------

async function openStudio(t, options = {}) {
  const {
    topic = TOPIC,
    media = mediaView(),
    jobs = [],
    style = "Color",
    needsReview = false,
    archived = false,
    view,
    api: provided,
  } = options;
  const api =
    provided ?? createMotionApi({ media, jobs });
  const h = await studio(t, {
    ...(archived ? { archived: [topic] } : { active: [topic] }),
    views: {
      [`${topic.id}:Video`]:
        view ?? videoView(topic, { style, needsReview }),
    },
    intercept: api.intercept,
  });
  h.page.setDefaultTimeout(15000);
  h.api = api;
  if (archived) {
    await h.waitForCollection([]);
    await h.showCollection("Archive");
  }
  await h.waitForCollection([topic.id]);
  await h.openOutputs(topic.id);
  await h.page.waitForSelector('[data-role="saved-review"]');
  return h;
}

const panel = (h) => h.outputs().locator('[data-role="motion"]');
const beatSelect = (h) => h.outputs().locator('[data-role="motion-beat"]');
const directionInput = (h) => h.outputs().locator('[data-role="motion-direction"]');
const seedInput = (h) => h.outputs().locator('[data-role="motion-seed"]');
const consentBox = (h) => h.outputs().locator('[data-role="motion-consent"]');
const queueButton = (h) => h.outputs().locator('[data-role="motion-queue"]');
const useButton = (h) => h.outputs().locator('[data-role="motion-use"]');
const restoreButton = (h) => h.outputs().locator('[data-role="motion-restore"]');
const compare = (h) => h.outputs().locator('[data-role="motion-compare"]');
const preview = (h) => h.outputs().locator('[data-role="motion-preview"]');
const mediaRefresh = (h) => h.outputs().locator('[data-role="media-refresh"]');
const mediaSelect = (h, slot) =>
  h.outputs().locator(`select[aria-label="${slot} asset"]`);
const jobRow = (h, n) =>
  h.outputs().locator(`[data-role="motion-job"][data-job-id="${jobId(n)}"]`);
const optionValues = (locator) =>
  locator.locator("option").evaluateAll((nodes) => nodes.map((node) => node.value));

async function openLibrary(h) {
  await h.outputs().locator('[data-role="media-open"]').click();
  await h.outputs().locator('[data-role="media-import"]').waitFor();
}

async function openMotion(h) {
  await openLibrary(h);
  await panel(h).waitFor();
  await beatSelect(h).waitFor();
}

async function fillRequest(h, { direction = DIRECTION, seed, agree = true } = {}) {
  await directionInput(h).fill(direction);
  if (seed !== undefined) await seedInput(h).fill(String(seed));
  if (agree) await consentBox(h).check();
}

const waitsForPost = (h, suffix) =>
  h.page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith(suffix),
  );
/** Polls a Node-side condition until it holds or the deadline passes. */
async function waitUntil(predicate, timeout = 15000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for a test condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const waitsForPut = (h, suffix) =>
  h.page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname.endsWith(suffix),
  );
const waitsForGet = (h, suffix) =>
  h.page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname.endsWith(suffix),
  );

test("standalone motion settings survive canceled section changes, Escape and browser Back", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
  });
  await openMotion(h);
  await directionInput(h).fill(DIRECTION);
  const original = h.page.url();
  const prompts = [];
  h.page.on("dialog", async (dialog) => {
    prompts.push(dialog.message());
    await dialog.dismiss();
  });
  await h.page.getByRole("navigation", { name: "Topic sections" })
    .getByRole("button", { name: "Narration" }).click();
  await h.page.keyboard.press("Escape");
  await h.page.goBack();
  await h.page.waitForURL(original);
  assert.deepEqual(prompts, Array(3).fill("Discard the unsaved motion settings?"));
  assert.equal(await directionInput(h).inputValue(), DIRECTION);
  assert.equal(await h.page.evaluate(() =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
  ), false);
  assert.equal(h.api.posts().length, 0);
});

// --- AC-1 -----------------------------------------------------------------

test("AC-1: motion is offered only for confirmed visual beats holding an imported still", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [
        still(1),
        footage(2),
        generatedClip(3, { job: jobId(3), source: assetId(4), beat: "Result" }),
        still(4),
        still(5),
      ],
      slots: {
        Hook: assetId(1),
        Setup: assetId(2),
        Result: assetId(3),
        Takeaway: assetId(5),
      },
    }),
    jobs: [job(3, { beat: "Result", sourceAssetId: assetId(4) })],
  });
  await openMotion(h);
  // Setup holds imported footage and Change holds nothing: neither is offered.
  assert.deepEqual(
    await beatSelect(h).locator("option").allTextContents(),
    ["Hook", "Result", "Takeaway"],
  );
  assert.equal(await panel(h).getAttribute("data-topic-id"), TOPIC.id);
  assert.equal(await panel(h).getAttribute("data-revision-id"), REV);
  await h.page.waitForTimeout(200);
  assert.equal(h.api.posts().length, 0, "opening the panel queues nothing");
});

test("AC-1: Documentary boards, flagged briefs and archived topics offer no motion", async (t) => {
  const media = mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } });
  const cases = [
    ["Documentary board", { style: "Documentary" }],
    ["flagged brief", { needsReview: true }],
    ["archived topic", { archived: true }],
  ];
  for (const [, options] of cases) {
    const h = await openStudio(t, { media, ...options });
    await openLibrary(h);
    await h.page.waitForTimeout(250);
    assert.equal(await panel(h).count(), 0, JSON.stringify(options));
    assert.equal(h.api.requests.length, 0, "no motion request is ever sent");
  }
});

test("AC-1: a saved board with no eligible still offers no motion at all", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({ assets: [footage(1)], slots: { Hook: assetId(1) } }),
  });
  await openLibrary(h);
  await h.page.waitForTimeout(250);
  assert.equal(await panel(h).count(), 0);
});

// --- AC-2 -----------------------------------------------------------------

test("crop and text-only advice require explicit actions and never queue a job", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({assets:[still(1), still(2)], slots:{ Hook:assetId(1), Setup:assetId(2) }}),
  });
  const page = h.page;
  const pair = {provider:"test", modelId:"local"};
  const sent = [];
  await page.route("**/api/ai/options", route => route.fulfill({json:{ret:0,data:{pairs:[pair]}}}));
  await page.route("**/api/ai/motion-plan", route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({json:{ret:0,data:{treatment:"motion",reason:"A quiet opening",direction:"Slide right."}}});
  });
  let available = false;
  await page.route("**/motion/still/*", route => available
    ? route.fulfill({contentType:"image/png",body:PNG_BYTES})
    : route.fulfill({status:503,body:"temporary"}));
  await openMotion(h);
  const click = name => page.getByRole("button",{name,exact:true}).click();
  await page.getByText(/Plan another 1.96 s/).waitFor();
  await click("Preview input crop");
  await page.getByText(/Image unavailable/).waitFor();
  available = true;
  await click("Retry crop");
  await page.getByText(/keeps about 58%/).waitFor();
  await click("Slow push");
  await consentBox(h).check();
  await click("Plan with AI");
  await page.getByText(/Send this saved scene/).waitFor();
  assert.equal(sent.length,0);
  await click("Send scene text for advice");
  await click("Use suggested direction");
  assert.deepEqual(sent,[{...pair,scene:SCENES[0],beat:"Hook",confirmed:true}]);
  assert.equal(await directionInput(h).inputValue(),"Slide right.");
  assert.equal(await consentBox(h).isChecked(),false);
  assert.equal(h.api.posts().length,0);
  await beatSelect(h).selectOption("Setup");
  assert.equal(await page.getByText("A quiet opening").count(),0);
  assert.equal(await directionInput(h).inputValue(), "");
});

test("AC-2: the request shows source, rights, beat, direction, seed, workflow, destination and retention", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [still(1, { name: "portrait.png", rights: "Own photograph" })],
      slots: { Hook: assetId(1) },
    }),
  });
  await openMotion(h);
  const shown = preview(h);
  assert.equal(await shown.getAttribute("data-beat"), "Hook");
  assert.equal(await shown.getAttribute("data-source-asset-id"), assetId(1));
  assert.equal(await shown.getAttribute("data-workflow"), WORKFLOW);
  assert.equal(await shown.locator('[data-part="motion-source-name"]').textContent(), "portrait.png");
  assert.equal(await shown.locator('[data-part="motion-source-id"]').textContent(), assetId(1));
  assert.equal(await shown.locator('[data-part="motion-rights"]').textContent(), "Own photograph");
  assert.equal(await shown.locator('[data-part="motion-beat"]').textContent(), "Hook");
  assert.equal(await shown.locator('[data-part="motion-seed"]').textContent(), "42");
  assert.equal(await shown.locator('[data-part="motion-workflow"]').textContent(), WORKFLOW);
  const destination = (await shown.locator('[data-part="motion-destination"]').textContent()) ?? "";
  assert.match(destination, /operator's configured ComfyUI instance/);
  assert.equal(
    /on this machine/i.test(destination),
    false,
    "the browser cannot establish that the instance is local",
  );
  const retention = (await shown.locator('[data-part="motion-retention"]').textContent()) ?? "";
  assert.match(retention, /may retain/i);
  assert.match(retention, /uploaded image/i);
  assert.match(retention, /history/i);
  assert.match(retention, /output/i);
  assert.match(retention, /privately forwarded/i);
  assert.equal(
    /on this machine/i.test(retention),
    false,
    "retention cannot claim the files stay local",
  );

  // The permission is asked explicitly and names both the image and the worker.
  const label = (await shown.locator('[data-part="motion-consent-label"]').textContent()) ?? "";
  assert.match(label, /permission/i);
  assert.match(label, /animate/i);
  assert.match(label, /ComfyUI instance/);
  assert.equal(await consentBox(h).isChecked(), false);

  // The preview describes exactly what would be sent: the trimmed direction
  // and the chosen seed.
  await directionInput(h).fill(`  ${DIRECTION}  `);
  assert.equal(await shown.locator('[data-part="motion-direction"]').textContent(), DIRECTION);
  await seedInput(h).fill("77");
  assert.equal(await shown.locator('[data-part="motion-seed"]').textContent(), "77");
  assert.equal(await shown.getAttribute("data-seed"), "77");
  assert.equal(await h.api.requests.length, 1, "only the opening read was sent");
});

// --- AC-3 -----------------------------------------------------------------

test("AC-3: no queue request without explicit permission and consent resets on a source change", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [still(1), still(2), still(3)],
      slots: { Hook: assetId(1), Setup: assetId(2) },
    }),
  });
  await openMotion(h);
  await directionInput(h).fill(DIRECTION);
  assert.equal(await queueButton(h).isDisabled(), true, "no permission yet");
  await queueButton(h).click({ force: true, timeout: 500 }).catch(() => {});
  await h.page.waitForTimeout(200);
  assert.equal(h.api.posts().length, 0);

  await consentBox(h).check();
  assert.equal(await queueButton(h).isDisabled(), false);
  // Another beat is another still: permission for one image is not the next.
  await beatSelect(h).selectOption("Setup");
  assert.equal(await consentBox(h).isChecked(), false);
  assert.equal(await queueButton(h).isDisabled(), true);
  assert.equal(await preview(h).getAttribute("data-source-asset-id"), assetId(2));

  // A refreshed saved view that swaps the still drops the permission too.
  await consentBox(h).check();
  assert.equal(await queueButton(h).isDisabled(), false);
  h.api.view = mediaView({
    assets: [still(1), still(2), still(3)],
    slots: { Hook: assetId(1), Setup: assetId(3) },
  });
  const refreshed = waitsForGet(h, "/media");
  await mediaRefresh(h).click();
  await refreshed;
  await h.page.waitForFunction(
    (id) => document.querySelector('[data-role="motion-preview"]')?.dataset.sourceAssetId === id,
    assetId(3),
  );
  assert.equal(await consentBox(h).isChecked(), false);
  assert.equal(await queueButton(h).isDisabled(), true);
  assert.equal(h.api.posts().length, 0);
});

// --- AC-4 -----------------------------------------------------------------

test("AC-4: Queue motion sends one exact request for repeated clicks while pending", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
  });
  h.api.reply = (entry) => (entry.method === "POST" ? null : undefined);
  await openMotion(h);
  await fillRequest(h, { direction: `  ${DIRECTION}  `, seed: 7 });
  await queueButton(h).click();
  // A second activation before React commits, then a forced click.
  await h.page.evaluate(() => {
    const button = document.querySelector('[data-role="motion-queue"]');
    button?.click();
    button?.click();
  });
  await h.outputs().locator('[data-role="motion-pending"]').waitFor();
  await queueButton(h).click({ force: true, timeout: 500 }).catch(() => {});
  // A click resolves before its request reaches the stub, so wait for it.
  await waitUntil(() => h.api.posts().length > 0);
  await h.page.waitForTimeout(250);
  const posts = h.api.posts();
  assert.equal(posts.length, 1);
  const body = JSON.parse(posts[0].body);
  assert.deepEqual(Object.keys(body).sort(), [
    "allowTransfer",
    "beat",
    "direction",
    "requestId",
    "seed",
    "sourceAssetId",
    "workflow",
  ]);
  assert.match(body.requestId, UUID);
  assert.deepEqual({ ...body, requestId: "placeholder" }, {
    requestId: "placeholder",
    beat: "Hook",
    sourceAssetId: assetId(1),
    direction: DIRECTION,
    seed: 7,
    workflow: WORKFLOW,
    allowTransfer: true,
  });
  assert.equal(posts[0].path, `/api/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/motion`);
});

// --- AC-5 -----------------------------------------------------------------

test("AC-5: a lost queue reply is recovered by replaying the same request ID", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
  });
  let dropped = false;
  h.api.reply = (entry, api) => {
    if (!dropped && entry.method === "POST" && /\/motion$/.test(entry.path)) {
      dropped = true;
      // The store commits the job, finishes it, and then the reply is lost.
      api.handle(entry);
      api.jobs[0].state = "ready";
      return { abort: true };
    }
    return undefined;
  };
  await openMotion(h);
  await fillRequest(h);
  await queueButton(h).click();

  const waiting = h.outputs().locator('[data-role="motion-waiting"]');
  await waiting.waitFor();
  assert.equal(h.api.posts().length, 1, "the lost request is never resent on its own");
  assert.equal(await queueButton(h).isDisabled(), true, "fresh submissions are blocked");
  assert.equal(await h.outputs().locator('[data-role="motion-job"]').count(), 0);
  assert.match((await waiting.textContent()) ?? "", /could not be confirmed/i);

  const replayed = waitsForPost(h, "/motion");
  const reRead = waitsForGet(h, "/motion");
  await h.outputs().locator('[data-role="motion-retry"]').click();
  await replayed;
  await reRead;
  await jobRow(h, 500).waitFor();

  const posts = h.api.posts();
  assert.equal(posts.length, 2);
  assert.equal(posts[1].body, posts[0].body, "the replay repeats the exact request and ID");
  assert.equal(h.api.jobs.length, 1, "no duplicate job was created");
  assert.equal(h.api.motionGets().length, 2, "the replay re-reads the saved motion view");
  // The original job is recovered even though it is already terminal.
  assert.equal(await jobRow(h, 500).getAttribute("data-state"), "ready");
  assert.equal(await h.outputs().locator('[data-role="motion-waiting"]').count(), 0);
  assert.equal(await compare(h).getAttribute("data-job-id"), jobId(500));
  assert.equal(await consentBox(h).isChecked(), false, "the confirmed request is consumed");
});

// --- AC-6 -----------------------------------------------------------------

test("AC-6: refresh shows the job states with the interrupted warning and a fresh retry is deliberate", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [still(1), still(2)],
      slots: { Hook: assetId(1), Setup: assetId(2) },
    }),
  });
  await openMotion(h);
  await fillRequest(h);
  const queued = waitsForPost(h, "/motion");
  await queueButton(h).click();
  await queued;
  await jobRow(h, 500).waitFor();
  assert.equal(await jobRow(h, 500).getAttribute("data-state"), "queued");
  assert.equal(await jobRow(h, 500).locator('[data-part="job-state"]').textContent(), "Queued");
  assert.equal(await consentBox(h).isChecked(), false, "the confirmed request is consumed");
  assert.equal(await queueButton(h).isDisabled(), true);

  h.api.setJobs([
    job(1, { beat: "Setup", sourceAssetId: assetId(2), state: "queued" }),
    job(2, { beat: "Setup", sourceAssetId: assetId(2), state: "running" }),
    job(3, { beat: "Hook", state: "interrupted" }),
    job(4, { beat: "Hook", state: "failed" }),
    job(5, { beat: "Hook", state: "ready" }),
  ]);
  const refreshed = waitsForGet(h, "/motion");
  await mediaRefresh(h).click();
  await refreshed;
  await jobRow(h, 5).waitFor();

  const expected = [
    [1, "Setup", "queued", "Queued"],
    [2, "Setup", "running", "Running"],
    [3, "Hook", "interrupted", "Interrupted"],
    [4, "Hook", "failed", "Failed"],
    [5, "Hook", "ready", "Ready"],
  ];
  for (const [n, beat, state, label] of expected) {
    const row = jobRow(h, Number(n));
    assert.equal(await row.getAttribute("data-state"), state);
    assert.equal(await row.getAttribute("data-beat"), beat);
    assert.equal(await row.locator('[data-part="job-state"]').textContent(), label);
  }
  // Only the interrupted attempt warns that the worker may still be running.
  assert.match(
    (await jobRow(h, 3).locator('[data-role="motion-interrupted-warning"]').textContent()) ?? "",
    /ComfyUI might still be running/i,
  );
  assert.equal(
    await jobRow(h, 4).locator('[data-role="motion-interrupted-warning"]').count(),
    0,
  );
  assert.equal(h.api.posts().length, 1, "a refresh never queues on its own");

  // The fresh retry is deliberate: a new direction, a new permission and a new
  // request ID, never a replay of the interrupted attempt.
  await fillRequest(h);
  assert.equal(await queueButton(h).isDisabled(), false);
  const retried = waitsForPost(h, "/motion");
  await queueButton(h).click();
  await retried;
  const posts = h.api.posts();
  assert.equal(posts.length, 2);
  assert.notEqual(JSON.parse(posts[1].body).requestId, JSON.parse(posts[0].body).requestId);
  assert.equal(JSON.parse(posts[1].body).beat, "Hook");
});

test("switching ComfyUI profiles requires fresh consent and preserves the selection", async t => {
  const h = await openStudio(t, {
    media: mediaView({assets:[still(1)], slots:{Hook:assetId(1)}}),
  });
  await openMotion(h);
  await fillRequest(h);
  const select = h.page.getByLabel("ComfyUI model and workflow");
  await select.selectOption("wan22-5b-shift5-v1");
  assert.equal(await consentBox(h).isChecked(),false);
  assert.equal(await queueButton(h).isDisabled(),true);
  await consentBox(h).check();
  await Promise.all([waitsForPost(h,"/motion"),queueButton(h).click()]);
  assert.equal(JSON.parse(h.api.posts()[0].body).workflow,"wan22-5b-shift5-v1");
});

test("ratings follow each candidate without selecting it",async t=>{
  const h=await openStudio(t,{
    media:mediaView({assets:[still(1)],slots:{Hook:assetId(1)}}),
    jobs:[job(1),job(2,{workflow:"wan22-a14b-v1"})],
  });
  await openMotion(h);
  const panel=compare(h).locator("details");
  await panel.locator("summary").click();
  for(const select of await panel.locator("select").all()) await select.selectOption("5");
  await panel.locator("summary").filter({hasText:"Strong"}).waitFor();
  await jobRow(h,1).getByRole("button").click();
  await panel.locator("summary").filter({hasText:"Unrated"}).waitFor();
  await panel.locator("input").check();
  await panel.locator("summary").filter({hasText:"Rejected"}).waitFor();
  await jobRow(h,2).getByRole("button").click();
  await panel.locator("summary").filter({hasText:"Strong"}).waitFor();
  assert.equal(h.api.choicePosts().length,0);
});

test("browser decodes a synthetic Wan-shaped clip and flags a freeze", {
  skip:process.env.VEYRA_TEST_MOTION_SCAN!=="yes",
},async t=>{
  const result=spawnSync("ffmpeg",["-v","error","-f","lavfi","-i","color=blue:size=480x832:rate=24",
    "-frames:v","49","-c:v","libx264","-movflags","frag_keyframe+empty_moov","-f","mp4","pipe:1"]);
  assert.equal(result.status,0);
  const h=await openStudio(t,{
    media:mediaView({assets:[still(1)],slots:{Hook:assetId(1)}}),jobs:[job(1)],
  });
  await h.page.route("**/motion/*/clip",route=>route.fulfill({contentType:"video/mp4",body:result.stdout}));
  await openMotion(h);
  await compare(h).locator("summary").click();
  await compare(h).getByRole("button",{name:"Check frames"}).click();
  await compare(h).getByText(/Little movement/).waitFor({timeout:30000});
});

// --- AC-7 -----------------------------------------------------------------

test("AC-7: a ready candidate compares the still with a looping muted clip labeled Generated motion", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
    jobs: [job(1, { state: "ready" })],
  });
  await openMotion(h);
  await compare(h).waitFor();
  assert.equal(await compare(h).getAttribute("data-job-id"), jobId(1));
  assert.equal(await compare(h).getAttribute("data-beat"), "Hook");
  const motionPath = `/api/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/motion/${jobId(1)}`;
  assert.equal(
    await compare(h).locator('[data-role="motion-source-image"]').getAttribute("src"),
    `${motionPath}/source`,
  );
  assert.equal(
    await compare(h).locator('[data-role="motion-clip"]').getAttribute("src"),
    `${motionPath}/clip`,
  );
  const playback = await compare(h)
    .locator('[data-role="motion-clip"]')
    .evaluate((element) => ({
      loop: element.loop,
      muted: element.muted,
      autoplay: element.autoplay,
    }));
  assert.equal(playback.loop, true, "the comparison loops");
  assert.equal(playback.muted, true, "the comparison is muted");
  assert.equal(playback.autoplay, false, "nothing plays by itself");
  assert.equal(
    await compare(h).locator('[data-role="motion-generated-label"]').textContent(),
    GENERATED,
  );
  const warning = (await compare(h).locator('[data-role="motion-artifact-warning"]').textContent()) ?? "";
  assert.match(warning, /deformation/i);
  assert.match(warning, /misleading/i);
  assert.equal(await useButton(h).count(), 1);

  // A clip whose job is not ready is never compared.
  const pending = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
    jobs: [job(2, { state: "running" })],
  });
  await openMotion(pending);
  await pending.page.waitForTimeout(250);
  assert.equal(await compare(pending).count(), 0);
  assert.equal(await useButton(pending).count(), 0);
  assert.equal(await jobRow(pending, 2).getAttribute("data-state"), "running");
});

// --- AC-8 -----------------------------------------------------------------

test("AC-8: a ready clip never selects itself and a failed render keeps the photo", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [still(1), still(2)],
      slots: { Hook: assetId(1), Setup: assetId(2) },
    }),
    jobs: [job(1, { state: "ready" }), job(2, { state: "failed" })],
  });
  await openMotion(h);
  await compare(h).waitFor();
  await h.page.waitForTimeout(400);
  assert.equal(h.api.posts().length, 0, "a finished render never selects itself");
  assert.equal(await compare(h).getAttribute("data-job-id"), jobId(1));
  assert.equal(await mediaSelect(h, "Hook").inputValue(), assetId(1));
  assert.equal(await mediaSelect(h, "Setup").inputValue(), assetId(2));
  assert.equal(h.api.view.slots.Hook, assetId(1));
  assert.equal(await jobRow(h, 2).getAttribute("data-state"), "failed");

  // A beat whose only attempt failed keeps its still and offers no comparison.
  const failed = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
    jobs: [job(3, { state: "failed" })],
  });
  await openMotion(failed);
  await jobRow(failed, 3).waitFor();
  await failed.page.waitForTimeout(250);
  assert.equal(await compare(failed).count(), 0);
  assert.equal(await mediaSelect(failed, "Hook").inputValue(), assetId(1));
  assert.equal(failed.api.posts().length, 0);
});

// --- AC-9 -----------------------------------------------------------------

test("AC-9: Use clip and Restore still send the displayed expectedAssetId and adopt matching replies", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
    jobs: [job(1, { state: "ready" })],
  });
  await openMotion(h);
  await compare(h).waitFor();

  const used = waitsForPost(h, "/choice");
  await useButton(h).click();
  await used;
  await restoreButton(h).waitFor();
  const clipId = h.api.view.slots.Hook;
  assert.notEqual(clipId, null);
  assert.equal(clipId, assetId(600), "the promoted clip is the new generated asset");
  assert.deepEqual(JSON.parse(h.api.choicePosts()[0].body), {
    action: "use",
    expectedAssetId: assetId(1),
  });
  // The returned view was adopted: the saved slot displays the clip.
  assert.equal(await mediaSelect(h, "Hook").inputValue(), clipId);
  assert.equal(await compare(h).getAttribute("data-job-id"), jobId(1));
  assert.equal(
    await h.outputs()
      .locator('[data-role="media-asset"]')
      .filter({ hasText: clipId })
      .locator('[data-part="generated-label"]')
      .textContent(),
    GENERATED,
  );
  assert.equal(await queueButton(h).count(), 0, "a beat holding a clip offers no new request");

  const restored = waitsForPost(h, "/choice");
  await restoreButton(h).click();
  await restored;
  await useButton(h).waitFor();
  assert.deepEqual(h.api.choicePosts().map((entry) => JSON.parse(entry.body)), [
    { action: "use", expectedAssetId: assetId(1) },
    { action: "restore", expectedAssetId: clipId },
  ]);
  assert.equal(await mediaSelect(h, "Hook").inputValue(), assetId(1));
  // The candidate stays available for comparison after the restore.
  assert.equal(await compare(h).getAttribute("data-job-id"), jobId(1));
  assert.equal(await queueButton(h).count(), 1);
  // The restored still is no longer assigned to a generated asset.
  assert.equal(
    await h.outputs()
      .locator('[data-role="media-asset"]')
      .filter({ hasText: clipId })
      .locator('[data-part="generated-label"]')
      .textContent(),
    GENERATED,
  );
});

// --- AC-10 ----------------------------------------------------------------

test("AC-10: generated assets are labeled and excluded from ordinary assignment options", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [
        still(1),
        still(2),
        generatedClip(3, { job: jobId(1), source: assetId(2), beat: "Setup" }),
      ],
      slots: { Hook: assetId(1), Setup: assetId(3) },
    }),
    jobs: [job(1, { beat: "Setup", sourceAssetId: assetId(2), assetId: assetId(3) })],
  });
  await openMotion(h);
  await beatSelect(h).selectOption("Setup");
  await restoreButton(h).waitFor();
  const clipRow = h.outputs()
    .locator('[data-role="media-asset"]')
    .filter({ hasText: assetId(3) });
  assert.equal(
    await clipRow.locator('[data-part="generated-label"]').textContent(),
    GENERATED,
  );
  assert.equal(
    await h.outputs()
      .locator('[data-role="media-asset"]')
      .filter({ hasText: assetId(1) })
      .locator('[data-part="generated-label"]')
      .count(),
    0,
  );
  // The assigned clip stays displayed in its own beat.
  assert.equal(await mediaSelect(h, "Setup").inputValue(), assetId(3));
  assert.equal((await optionValues(mediaSelect(h, "Setup"))).includes(assetId(3)), true);
  // No other beat may pick it, while ordinary stills remain options.
  for (const slot of BEATS.filter((name) => name !== "Setup")) {
    const values = await optionValues(mediaSelect(h, slot));
    assert.equal(values.includes(assetId(3)), false, slot);
    assert.equal(values.includes(assetId(1)), true, slot);
  }
  const audioValues = await optionValues(mediaSelect(h, "Audio"));
  assert.equal(audioValues.includes(assetId(3)), false);
});

// --- AC-11 ----------------------------------------------------------------

test("AC-11: an asset with incomplete provenance is rejected", async (t) => {
  const missingBeat = generatedClip(3, { job: jobId(1), source: assetId(2), beat: "Setup" });
  delete missingBeat.generated.beat;
  const cases = [
    ["a missing provenance field", missingBeat, { Hook: assetId(1) }],
    [
      "another revision's clip assigned to a slot",
      generatedClip(3, { job: jobId(1), source: assetId(2), beat: "Hook", revision: OTHER_REV }),
      { Hook: assetId(3) },
    ],
    [
      "a clip assigned to another beat",
      generatedClip(3, { job: jobId(1), source: assetId(2), beat: "Setup" }),
      { Hook: assetId(3) },
    ],
  ];
  for (const [name, broken, slots] of cases) {
    const h = await openStudio(t, {
      media: mediaView({ assets: [still(1), still(2), broken], slots }),
    });
    await h.outputs().locator('[data-role="media-open"]').click();
    await h.outputs().locator('[data-role="media-unknown"]').waitFor();
    assert.equal(await panel(h).count(), 0, name);
  }
});

test("B1: a promoted clip from an earlier revision stays valid library metadata on later revisions", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
    jobs: [job(1, { state: "ready" })],
  });
  await openMotion(h);
  await compare(h).waitFor();
  const used = waitsForPost(h, "/choice");
  await useButton(h).click();
  await used;
  await restoreButton(h).waitFor();
  const promotedId = h.api.view.slots.Hook;
  assert.equal(promotedId, assetId(600));

  // Save another Video revision of the same topic. Its library is topic-wide:
  // the promoted clip still carries the older revision's provenance.
  await h.outputs()
    .locator('[data-role="storyboard-scene-tab"][data-scene="Hook"]')
    .click();
  await h.outputs().locator('[data-role="scene-line"]').fill("A newer saved hook");
  const saved = waitsForPost(h, "/revisions");
  await h.outputs().locator('[data-role="outputs-save"]').click();
  await saved;
  const nextRevision = h.fixture.view(TOPIC.id, "Video").history[0].revision.id;
  assert.notEqual(nextRevision, REV);
  // The newer revision's saved view lists the topic library with an empty
  // slot assignment: the clip's provenance belongs to REV.
  const nextView = mediaView({
    assets: [...h.api.view.assets],
    revision: nextRevision,
  });
  h.api.reply = (entry, api) => {
    if (
      entry.method === "GET" &&
      entry.path.endsWith("/media") &&
      revisionOf(entry.path) === nextRevision
    ) {
      return ok(nextView);
    }
    if (
      entry.method === "GET" &&
      /\/motion$/.test(entry.path) &&
      revisionOf(entry.path) === nextRevision
    ) {
      return ok({ revisionId: nextRevision, jobs: [] });
    }
    return undefined;
  };
  await h.page.waitForFunction(
    (rev) =>
      document.querySelector('[data-role="media-library"]')?.dataset.revisionId === rev,
    nextRevision,
  );
  await openLibrary(h);
  await h.outputs().locator('[data-role="media-assets"]').waitFor();
  assert.equal(await h.outputs().locator('[data-role="media-unknown"]').count(), 0);
  const clipRow = h.outputs()
    .locator('[data-role="media-asset"]')
    .filter({ hasText: promotedId });
  assert.equal(
    await clipRow.locator('[data-part="generated-label"]').textContent(),
    GENERATED,
  );
  // The clip is not offered as a generic assignment option on the new revision.
  for (const slot of BEATS) {
    const values = await optionValues(mediaSelect(h, slot));
    assert.equal(values.includes(promotedId), false, slot);
  }
});

test("AC-11: a late queue reply for a changed source is discarded", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [still(1), still(2)],
      slots: { Hook: assetId(1) },
    }),
  });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let held = false;
  h.api.reply = (entry, api) => {
    if (!held && entry.method === "POST" && /\/motion$/.test(entry.path)) {
      held = true;
      return gate.then(() => api.handle(entry));
    }
    return undefined;
  };
  await openMotion(h);
  await fillRequest(h);
  await queueButton(h).click();
  await h.outputs().locator('[data-role="motion-pending"]').waitFor();

  // The creator replaces the still while the reply is still in flight.
  const assigned = waitsForPut(h, "/media");
  await mediaSelect(h, "Hook").selectOption(assetId(2));
  await h.outputs()
    .locator('[data-role="media-confirm"][aria-label="Confirm Hook selection"]')
    .click();
  await assigned;
  await h.page.waitForFunction(
    (id) => document.querySelector('[data-role="motion-preview"]')?.dataset.sourceAssetId === id,
    assetId(2),
  );

  release();
  // The pending notice clears once the late reply has been handled.
  await h.outputs()
    .locator('[data-role="motion-pending"]')
    .waitFor({ state: "detached" });
  await h.page.waitForTimeout(100);
  assert.equal(await h.outputs().locator('[data-role="motion-job"]').count(), 0);
  assert.equal(await compare(h).count(), 0);
  assert.equal(await mediaSelect(h, "Hook").inputValue(), assetId(2));
  assert.equal(await h.outputs().locator('[data-role="motion-pending"]').count(), 0);
});

test("AC-11: a late motion view for an earlier revision never alters the active panel", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
  });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let held = false;
  h.api.reply = (entry) => {
    if (!held && entry.method === "GET" && /\/motion$/.test(entry.path)) {
      held = true;
      return gate.then(() => ok({ revisionId: REV, jobs: [job(9, { state: "ready" })] }));
    }
    return undefined;
  };
  await openLibrary(h);
  await h.outputs().locator('[data-role="motion-pending"]').waitFor();

  // The saved head moves on while the earlier revision's view is in flight.
  await h.outputs()
    .locator('[data-role="storyboard-scene-tab"][data-scene="Hook"]')
    .click();
  await h.outputs().locator('[data-role="scene-line"]').fill("A newly saved hook");
  const saved = waitsForPost(h, "/revisions");
  await h.outputs().locator('[data-role="outputs-save"]').click();
  await saved;
  const nextRevision = h.fixture.view(TOPIC.id, "Video").history[0].revision.id;
  await h.page.waitForFunction(
    (rev) =>
      document.querySelector('[data-role="media-library"]')?.dataset.revisionId === rev,
    nextRevision,
  );
  await openMotion(h);

  release();
  await h.page.waitForTimeout(400);
  assert.equal(await panel(h).getAttribute("data-revision-id"), nextRevision);
  assert.equal(await h.outputs().locator('[data-role="motion-job"]').count(), 0);
  assert.equal(await compare(h).count(), 0);
  assert.equal(await h.outputs().locator('[data-role="motion-unknown"]').count(), 0);
});

// --- AC-12 ----------------------------------------------------------------

test("AC-12: a refused or lost choice reloads both views without repeating the mutation", async (t) => {
  for (const mode of ["refused", "lost"]) {
    const h = await openStudio(t, {
      media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
      jobs: [job(1, { state: "ready" })],
    });
    h.api.reply = (entry) => {
      if (entry.method === "POST" && /\/choice$/.test(entry.path)) {
        return mode === "refused" ? httpError(409) : { abort: true };
      }
      return undefined;
    };
    await openMotion(h);
    await compare(h).waitFor();
    const before = {
      media: h.api.mediaGets().length,
      motion: h.api.motionGets().length,
    };
    const reloadedMedia = waitsForGet(h, "/media");
    const reloadedMotion = waitsForGet(h, "/motion");
    await useButton(h).click();
    await reloadedMedia;
    await reloadedMotion;
    const problem = h.outputs().locator('[data-role="motion-problem"]');
    await problem.waitFor();
    assert.equal(h.api.choicePosts().length, 1, mode);
    assert.equal(h.api.mediaGets().length, before.media + 1, `${mode}: saved media reloaded`);
    assert.equal(h.api.motionGets().length, before.motion + 1, `${mode}: motion reloaded`);
    assert.match(
      (await problem.textContent()) ?? "",
      mode === "refused" ? /refused/i : /could not be confirmed/i,
    );
    assert.equal(await mediaSelect(h, "Hook").inputValue(), assetId(1));
    assert.equal(await useButton(h).count(), 1, "the candidate is still offered");
    assert.equal(await h.outputs().locator('[data-role="motion-retry"]').count(), 0);
  }
});

// --- AC-13 ----------------------------------------------------------------

test("AC-13: each confirmed slot change refreshes the preview eligibility once, including the restore", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
    jobs: [job(1, { state: "ready" })],
  });
  await openMotion(h);
  const previewsPath = `/api/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews`;
  const previewGets = () =>
    h.requests.filter((entry) => entry.method === "GET" && entry.path === previewsPath).length;
  const opened = waitsForGet(h, "/previews");
  await h.outputs().locator('[data-role="video-preview-open"]').click();
  await opened;
  await h.page.waitForTimeout(200);
  const before = previewGets();
  assert.equal(before, 1, "the preview read its eligibility once when opened");

  const used = waitsForPost(h, "/choice");
  const afterUse = waitsForGet(h, "/previews");
  await useButton(h).click();
  await used;
  await afterUse;
  await restoreButton(h).waitFor();
  await h.page.waitForTimeout(300);
  assert.equal(previewGets(), before + 1, "the confirmed use refreshes eligibility once");

  const restored = waitsForPost(h, "/choice");
  const afterRestore = waitsForGet(h, "/previews");
  await restoreButton(h).click();
  await restored;
  await afterRestore;
  await useButton(h).waitFor();
  await h.page.waitForTimeout(300);
  assert.equal(previewGets(), before + 2, "the confirmed restore refreshes eligibility once");
});

// --- AC-14 ----------------------------------------------------------------

test("AC-14: a motion selection preserves unsaved work, Audio and an approved Post download", async (t) => {
  const topic = both(41, "Both studio");
  const audioId = assetId(9);
  const api = createMotionApi({
    media: mediaView({
      assets: [still(1), still(2), still(3), still(4), still(5), audio(9)],
      slots: {
        Hook: assetId(1),
        Setup: assetId(2),
        Change: assetId(3),
        Result: assetId(4),
        Takeaway: assetId(5),
        Audio: audioId,
      },
    }),
    jobs: [job(1, { state: "ready" })],
  });
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: "# Saved post",
          revision: 501,
          snapshot: 1,
          editorial: approved(),
        }),
      ],
      choices: [choice(1)],
    }),
    [`${topic.id}:Video`]: videoView(topic),
  };
  const h = await studio(t, { active: [topic], views, intercept: api.intercept });
  h.page.setDefaultTimeout(15000);
  await h.waitForCollection([topic.id]);
  await h.openOutputs(topic.id);
  await h.outputs()
    .locator('[data-role="outputs-kinds"]')
    .getByRole("button", { name: "Video", exact: true })
    .click();
  await h.page.waitForSelector('[data-role="saved-review"]');
  // Unsaved storyboard text beside the library.
  await h.outputs()
    .locator('[data-role="storyboard-scene-tab"][data-scene="Hook"]')
    .click();
  await h.outputs().locator('[data-role="scene-line"]').fill("An unsaved hook line");
  await openLibrary(h);
  await compare(h).waitFor();

  const used = waitsForPost(h, "/choice");
  await useButton(h).click();
  await used;
  await restoreButton(h).waitFor();

  assert.equal(
    await h.outputs().locator('[data-role="scene-line"]').inputValue(),
    "An unsaved hook line",
    "the unsaved storyboard draft is untouched",
  );
  assert.equal(await mediaSelect(h, "Setup").inputValue(), assetId(2));
  assert.equal(await mediaSelect(h, "Change").inputValue(), assetId(3));
  assert.equal(await mediaSelect(h, "Result").inputValue(), assetId(4));
  assert.equal(await mediaSelect(h, "Takeaway").inputValue(), assetId(5));
  assert.equal(await mediaSelect(h, "Audio").inputValue(), audioId);
  assert.equal(api.view.slots.Audio, audioId);

  // Leaving the dirty Video draft asks first; the approved Post still exports.
  h.page.once("dialog", (dialog) => dialog.accept());
  await h.outputs()
    .locator('[data-role="outputs-kinds"]')
    .getByRole("button", { name: "Post", exact: true })
    .click();
  await h.outputs().locator('[data-role="post-download-actions"]').waitFor();
  const downloads = [];
  h.page.on("download", (download) => downloads.push(download));
  const fresh = waitsForGet(h, "/outputs/Post/revisions");
  const saved = h.page.waitForEvent("download");
  await h.outputs().getByRole("button", { name: "Markdown", exact: true }).click();
  await fresh;
  await saved;
  await settled(h.page);
  assert.equal(downloads.length, 1, "the approved Post is still downloadable");
  assert.equal(downloads[0].suggestedFilename(), `topic-${topic.id}-post-r1.md`);
});

// --- B7 -------------------------------------------------------------------

test("B7: consent is cleared across beat and source round trips", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [still(1), still(2), still(3)],
      slots: { Hook: assetId(1), Setup: assetId(2) },
    }),
  });
  await openMotion(h);
  await consentBox(h).check();
  assert.equal(await consentBox(h).isChecked(), true);
  await beatSelect(h).selectOption("Setup");
  assert.equal(await consentBox(h).isChecked(), false);
  await beatSelect(h).selectOption("Hook");
  assert.equal(
    await consentBox(h).isChecked(),
    false,
    "Hook -> Setup -> Hook must not restore the old permission",
  );

  // A source change and return must not restore it either.
  await consentBox(h).check();
  assert.equal(await consentBox(h).isChecked(), true);
  h.api.view = mediaView({
    assets: [still(1), still(2), still(3)],
    slots: { Hook: assetId(3), Setup: assetId(2) },
  });
  const swapped = waitsForGet(h, "/media");
  await mediaRefresh(h).click();
  await swapped;
  await h.page.waitForFunction(
    (id) => document.querySelector('[data-role="motion-preview"]')?.dataset.sourceAssetId === id,
    assetId(3),
  );
  assert.equal(await consentBox(h).isChecked(), false);
  h.api.view = mediaView({
    assets: [still(1), still(2), still(3)],
    slots: { Hook: assetId(1), Setup: assetId(2) },
  });
  const returned = waitsForGet(h, "/media");
  await mediaRefresh(h).click();
  await returned;
  await h.page.waitForFunction(
    (id) => document.querySelector('[data-role="motion-preview"]')?.dataset.sourceAssetId === id,
    assetId(1),
  );
  assert.equal(
    await consentBox(h).isChecked(),
    false,
    "still 1 -> still 3 -> still 1 must not restore the old permission",
  );

  // Returning through a generated slot and restore clears it as well.
  const h2 = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
    jobs: [job(1, { state: "ready" })],
  });
  await openMotion(h2);
  await compare(h2).waitFor();
  await consentBox(h2).check();
  assert.equal(await consentBox(h2).isChecked(), true);
  const used = waitsForPost(h2, "/choice");
  await useButton(h2).click();
  await used;
  await restoreButton(h2).waitFor();
  assert.equal(await consentBox(h2).count(), 0, "a generated slot shows no consent");
  const restored = waitsForPost(h2, "/choice");
  await restoreButton(h2).click();
  await restored;
  await useButton(h2).waitFor();
  assert.equal(
    await consentBox(h2).isChecked(),
    false,
    "a detour through a generated slot must not restore the old permission",
  );
});

// --- B9 -------------------------------------------------------------------

test("B9: an earlier ready attempt is selectable and survives use and restore", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
    jobs: [job(1, { state: "ready" }), job(2, { state: "ready" })],
  });
  await openMotion(h);
  await compare(h).waitFor();
  assert.equal(
    await compare(h).getAttribute("data-job-id"),
    jobId(2),
    "the newest ready attempt is the default comparison",
  );
  const olderSelect = jobRow(h, 1).locator('[data-role="motion-job-select"]');
  await olderSelect.waitFor();
  assert.equal(
    await jobRow(h, 2).locator('[data-role="motion-job-select"]').getAttribute("aria-pressed"),
    "true",
  );
  await olderSelect.click();
  await h.page.waitForFunction(
    (id) => document.querySelector('[data-role="motion-compare"]')?.dataset.jobId === id,
    jobId(1),
  );
  assert.equal(await compare(h).getAttribute("data-job-id"), jobId(1));

  const used = waitsForPost(h, "/choice");
  await useButton(h).click();
  await used;
  await restoreButton(h).waitFor();
  assert.deepEqual(JSON.parse(h.api.choicePosts()[0].body), {
    action: "use",
    expectedAssetId: assetId(1),
  });
  assert.equal(h.api.view.slots.Hook, assetId(600));

  const restored = waitsForPost(h, "/choice");
  await restoreButton(h).click();
  await restored;
  await useButton(h).waitFor();
  assert.equal(h.api.view.slots.Hook, assetId(1));
  assert.equal(
    await compare(h).getAttribute("data-job-id"),
    jobId(1),
    "the older selected attempt is still reachable after restore",
  );
  assert.equal(
    await jobRow(h, 1).locator('[data-role="motion-job-select"]').getAttribute("aria-pressed"),
    "true",
  );
  // The newer attempt can still be selected again.
  await jobRow(h, 2).locator('[data-role="motion-job-select"]').click();
  await h.page.waitForFunction(
    (id) => document.querySelector('[data-role="motion-compare"]')?.dataset.jobId === id,
    jobId(2),
  );
  assert.equal(await compare(h).getAttribute("data-job-id"), jobId(2));
});

// --- B5 -------------------------------------------------------------------

test("B5: a pending motion choice holds the shared guard against ordinary assignments", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [still(1), still(2)],
      slots: { Hook: assetId(1), Setup: assetId(2) },
    }),
    jobs: [job(1, { state: "ready" })],
  });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let held = false;
  h.api.reply = (entry) => {
    if (!held && entry.method === "POST" && /\/choice$/.test(entry.path)) {
      held = true;
      return gate.then(() => undefined);
    }
    return undefined;
  };
  await openMotion(h);
  await compare(h).waitFor();
  await useButton(h).click();
  await h.outputs().locator('[data-role="motion-pending"]').waitFor();

  assert.equal(await mediaSelect(h, "Setup").isDisabled(), true);
  assert.equal(
    await h.outputs()
      .locator('[data-role="media-confirm"][aria-label="Confirm Setup selection"]')
      .isDisabled(),
    true,
  );
  assert.equal(
    await h.outputs()
      .locator('[data-role="media-clear"][aria-label="Clear Setup selection"]')
      .isDisabled(),
    true,
  );
  assert.equal(await h.outputs().locator('[data-role="media-file"]').isDisabled(), true);
  assert.equal(await h.outputs().locator('[data-role="media-import"]').isDisabled(), true);

  // An ordinary assignment cannot slip in while the choice holds the guard.
  await h
    .outputs()
    .locator('[data-role="media-confirm"][aria-label="Confirm Setup selection"]')
    .click({ force: true, timeout: 500 })
    .catch(() => {});
  await h.page.waitForTimeout(150);
  assert.equal(
    h.api.mediaRequests.filter((entry) => entry.method === "PUT").length,
    0,
  );

  release();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="motion-restore"]') !== null,
  );
  await h.page.waitForFunction(
    () => document.querySelector('select[aria-label="Setup asset"]')?.disabled === false,
  );
  assert.equal(h.api.view.slots.Hook, assetId(600));
  assert.equal(await mediaSelect(h, "Hook").inputValue(), assetId(600));
  assert.equal(await mediaSelect(h, "Setup").inputValue(), assetId(2));
});

test("B5: a pending ordinary media assignment holds the shared guard against a choice", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [still(1), still(2)],
      slots: { Hook: assetId(1), Setup: assetId(2) },
    }),
    jobs: [job(1, { state: "ready" })],
  });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let held = false;
  h.api.reply = (entry) => {
    if (!held && entry.method === "PUT" && entry.path.endsWith("/media")) {
      held = true;
      return gate.then(() => undefined);
    }
    return undefined;
  };
  await openMotion(h);
  await compare(h).waitFor();
  await mediaSelect(h, "Setup").selectOption(assetId(1));
  await h.outputs()
    .locator('[data-role="media-confirm"][aria-label="Confirm Setup selection"]')
    .click();
  await h.outputs().locator('[data-role="media-pending"]').waitFor();
  assert.equal(await useButton(h).isDisabled(), true);
  await h
    .outputs()
    .locator('[data-role="motion-use"]')
    .click({ force: true, timeout: 500 })
    .catch(() => {});
  await h.page.waitForTimeout(150);
  assert.equal(h.api.choicePosts().length, 0, "no choice can start while media is saving");
  release();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="motion-use"]')?.disabled === false,
  );
  assert.equal(await mediaSelect(h, "Setup").inputValue(), assetId(1));
  assert.equal(h.api.choicePosts().length, 0);
});

test("B5: a delayed older choice reply never replaces a newer confirmed media view", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [still(1), still(2)],
      slots: { Hook: assetId(1), Setup: null },
    }),
    jobs: [job(1, { state: "ready" })],
  });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let heldReply = null;
  h.api.reply = (entry, api) => {
    if (entry.method === "POST" && /\/choice$/.test(entry.path)) {
      // The server commits the choice now, but its reply is held in flight.
      const reply = api.handle(entry);
      heldReply = reply;
      return gate.then(() => reply);
    }
    return undefined;
  };
  await openMotion(h);
  await compare(h).waitFor();
  await useButton(h).click();
  await h.outputs().locator('[data-role="motion-pending"]').waitFor();
  // The pending notice can show before the choice reaches the stub.
  await waitUntil(() => heldReply !== null);

  // A newer confirmed media assignment lands while the older reply is delayed;
  // the manual refresh shows that newer view.
  h.api.view = {
    ...h.api.view,
    slots: { ...h.api.view.slots, Setup: assetId(2) },
  };
  const refreshed = waitsForGet(h, "/media");
  await h.outputs().locator('[data-role="media-refresh"]').click();
  await refreshed;
  await h.page.waitForFunction(
    (id) => document.querySelector('select[aria-label="Setup asset"]')?.value === id,
    assetId(2),
  );
  const mediaGets = h.api.mediaGets().length;
  const motionGets = h.api.motionGets().length;

  release();
  const problem = h.outputs().locator('[data-role="motion-problem"]');
  await problem.waitFor();
  assert.match((await problem.textContent()) ?? "", /saved media changed/i);
  // Both views were reconciled; the stale reply did not revert Setup.
  await h.page.waitForFunction(
    (id) => document.querySelector('select[aria-label="Setup asset"]')?.value === id,
    assetId(2),
  );
  assert.equal(await mediaSelect(h, "Setup").inputValue(), assetId(2));
  assert.equal(await mediaSelect(h, "Hook").inputValue(), assetId(600));
  assert.equal(h.api.mediaGets().length >= mediaGets + 1, true);
  assert.equal(h.api.motionGets().length >= motionGets + 1, true);
  assert.equal(h.api.choicePosts().length, 1, "the choice is never repeated");
});

// --- B6 -------------------------------------------------------------------

test("B6: choice recovery requires both views and stays unresolved when the motion read fails", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({ assets: [still(1)], slots: { Hook: assetId(1) } }),
    jobs: [job(1, { state: "ready" })],
  });
  let motionGets = 0;
  let failMotion = false;
  h.api.reply = (entry) => {
    if (entry.method === "POST" && /\/choice$/.test(entry.path)) {
      return httpError(409);
    }
    if (entry.method === "GET" && /\/motion$/.test(entry.path)) {
      motionGets += 1;
      if (failMotion) return { abort: true };
    }
    return undefined;
  };
  await openMotion(h);
  await compare(h).waitFor();
  assert.equal(motionGets, 1);

  failMotion = true;
  const mediaBefore = h.api.mediaGets().length;
  const reloadedMedia = waitsForGet(h, "/media");
  await useButton(h).click();
  await reloadedMedia;
  const unresolvedBox = h.outputs().locator('[data-role="motion-unresolved"]');
  await unresolvedBox.waitFor();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="motion-reconcile"]') !== null,
  );
  assert.equal(h.api.choicePosts().length, 1);
  assert.equal(h.api.mediaGets().length, mediaBefore + 1, "the media reload succeeded");
  assert.equal(motionGets, 2, "the motion reload was attempted and failed");
  const text = (await unresolvedBox.textContent()) ?? "";
  assert.match(text, /could not be reloaded/i);
  assert.equal(/both views were reloaded/i.test(text), false);
  assert.equal(await useButton(h).isDisabled(), true);
  assert.equal(await h.outputs().locator('[data-role="motion-reconcile"]').isDisabled(), false);

  // The refresh-only recovery validates both views before re-enabling choices.
  failMotion = false;
  const recoveredMedia = waitsForGet(h, "/media");
  const recoveredMotion = waitsForGet(h, "/motion");
  await h.outputs().locator('[data-role="motion-reconcile"]').click();
  await recoveredMedia;
  await recoveredMotion;
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="motion-unresolved"]') === null,
  );
  assert.equal(h.api.choicePosts().length, 1, "recovery never repeats the mutation");
  assert.equal(await useButton(h).isDisabled(), false);
  assert.equal(await h.outputs().locator('[data-role="motion-reconcile"]').count(), 0);
});

test("B6: the unresolved warning and recovery action survive switching beats", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [still(1), still(2)],
      slots: { Hook: assetId(1), Setup: assetId(2) },
    }),
    jobs: [job(1, { state: "ready" })],
  });
  let motionGets = 0;
  let failMotion = false;
  h.api.reply = (entry) => {
    if (entry.method === "POST" && /\/choice$/.test(entry.path)) {
      return httpError(409);
    }
    if (entry.method === "GET" && /\/motion$/.test(entry.path)) {
      motionGets += 1;
      if (failMotion) return { abort: true };
    }
    return undefined;
  };
  await openMotion(h);
  await compare(h).waitFor();

  failMotion = true;
  await useButton(h).click();
  const unresolvedBox = h.outputs().locator('[data-role="motion-unresolved"]');
  await unresolvedBox.waitFor();
  assert.equal(motionGets, 2);

  // Switching beats clears the transient problem but never the unresolved
  // warning or its accessible recovery action.
  await beatSelect(h).selectOption("Setup");
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="motion"]')?.dataset.beat === "Setup",
  );
  assert.equal(await h.outputs().locator('[data-role="motion-problem"]').count(), 0);
  assert.equal(await unresolvedBox.count(), 1);
  assert.equal(
    await h.outputs().locator('[data-role="motion-reconcile"]').count(),
    1,
    "the reconciliation action is still offered",
  );
  await fillRequest(h);
  assert.equal(
    await queueButton(h).isDisabled(),
    true,
    "queueing stays disabled while the choice is unresolved",
  );

  await beatSelect(h).selectOption("Hook");
  await compare(h).waitFor();
  assert.equal(await useButton(h).isDisabled(), true);
  assert.equal(await unresolvedBox.count(), 1);

  failMotion = false;
  const recoveredMedia = waitsForGet(h, "/media");
  const recoveredMotion = waitsForGet(h, "/motion");
  await h.outputs().locator('[data-role="motion-reconcile"]').click();
  await recoveredMedia;
  await recoveredMotion;
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="motion-unresolved"]') === null,
  );
  assert.equal(await useButton(h).isDisabled(), false);
  assert.equal(await h.outputs().locator('[data-role="motion-reconcile"]').count(), 0);
});

// --- B12 ------------------------------------------------------------------

test("B12: refresh-only recovery holds the shared guard against an overlapping ordinary assignment", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [still(1), still(2)],
      slots: { Hook: assetId(1), Setup: assetId(2) },
    }),
    jobs: [job(1, { state: "ready" })],
  });
  let failMotion = false;
  let holdMedia = false;
  let releaseMedia = () => {};
  let mediaGate = Promise.resolve();
  let heldSnapshot = null;
  h.api.reply = (entry, api) => {
    if (entry.method === "POST" && /\/choice$/.test(entry.path)) {
      return httpError(409);
    }
    if (entry.method === "GET" && /\/motion$/.test(entry.path)) {
      if (failMotion) return { abort: true };
    }
    if (holdMedia && entry.method === "GET" && entry.path.endsWith("/media")) {
      holdMedia = false;
      // The pre-assignment snapshot, held in flight until after the click.
      heldSnapshot = api.handle(entry);
      return mediaGate.then(() => heldSnapshot);
    }
    return undefined;
  };
  await openMotion(h);
  await compare(h).waitFor();
  failMotion = true;
  await useButton(h).click();
  await h.outputs().locator('[data-role="motion-unresolved"]').waitFor();
  failMotion = false;

  mediaGate = new Promise((resolve) => {
    releaseMedia = resolve;
  });
  holdMedia = true;
  const mediaGetsBefore = h.api.mediaGets().length;
  await h.outputs().locator('[data-role="motion-reconcile"]').click();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="motion-pending"]') !== null,
  );
  await h.page.waitForFunction(
    () => document.querySelector('select[aria-label="Setup asset"]')?.disabled === true,
  );
  // The recovery read is in flight once the stub holds its snapshot.
  await waitUntil(
    () => h.api.mediaGets().length > mediaGetsBefore && heldSnapshot !== null,
  );
  assert.equal(
    await mediaSelect(h, "Setup").isDisabled(),
    true,
    "media controls are withheld while recovery holds the guard",
  );
  assert.equal(await mediaSelect(h, "Hook").isDisabled(), true);
  const putsBefore = h.api.mediaRequests.filter((entry) => entry.method === "PUT").length;
  await h.outputs()
    .locator('[data-role="media-confirm"][aria-label="Confirm Setup selection"]')
    .click({ force: true, timeout: 500 })
    .catch(() => {});
  await h.page.waitForTimeout(150);
  assert.equal(
    h.api.mediaRequests.filter((entry) => entry.method === "PUT").length,
    putsBefore,
    "no ordinary assignment can overlap the recovery read",
  );

  releaseMedia();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="motion-unresolved"]') === null,
  );
  assert.equal(await mediaSelect(h, "Setup").inputValue(), assetId(2));
  assert.equal(await mediaSelect(h, "Hook").inputValue(), assetId(1));

  // The guard is released: an ordinary assignment works after recovery.
  await mediaSelect(h, "Setup").selectOption(assetId(1));
  const assigned = waitsForPut(h, "/media");
  await h.outputs()
    .locator('[data-role="media-confirm"][aria-label="Confirm Setup selection"]')
    .click();
  await assigned;
  await h.page.waitForFunction(
    (id) => document.querySelector('select[aria-label="Setup asset"]')?.value === id,
    assetId(1),
  );
  assert.equal(await mediaSelect(h, "Setup").inputValue(), assetId(1));
});

test("B12: refresh-only recovery is refused while an ordinary media assignment is pending", async (t) => {
  const h = await openStudio(t, {
    media: mediaView({
      assets: [still(1), still(2)],
      slots: { Hook: assetId(1), Setup: assetId(2) },
    }),
    jobs: [job(1, { state: "ready" })],
  });
  let failMotion = false;
  let holdPut = false;
  let releasePut = () => {};
  let putGate = Promise.resolve();
  h.api.reply = (entry) => {
    if (entry.method === "POST" && /\/choice$/.test(entry.path)) {
      return httpError(409);
    }
    if (entry.method === "GET" && /\/motion$/.test(entry.path)) {
      if (failMotion) return { abort: true };
    }
    if (holdPut && entry.method === "PUT" && entry.path.endsWith("/media")) {
      holdPut = false;
      return putGate.then(() => undefined);
    }
    return undefined;
  };
  await openMotion(h);
  await compare(h).waitFor();
  failMotion = true;
  await useButton(h).click();
  await h.outputs().locator('[data-role="motion-unresolved"]').waitFor();
  failMotion = false;

  putGate = new Promise((resolve) => {
    releasePut = resolve;
  });
  holdPut = true;
  await mediaSelect(h, "Setup").selectOption(assetId(1));
  await h.outputs()
    .locator('[data-role="media-confirm"][aria-label="Confirm Setup selection"]')
    .click();
  await h.outputs().locator('[data-role="media-pending"]').waitFor();
  // The pending notice can show before the assignment reaches the stub.
  await waitUntil(() =>
    h.api.mediaRequests.some(
      (entry) => entry.method === "PUT" && entry.path.endsWith("/media"),
    ),
  );
  const mediaGets = h.api.mediaGets().length;
  const motionGets = h.api.motionGets().length;
  const reconcileButton = h.outputs().locator('[data-role="motion-reconcile"]');
  assert.equal(await reconcileButton.isDisabled(), true);
  await reconcileButton.click({ force: true, timeout: 500 }).catch(() => {});
  await h.page.waitForTimeout(150);
  assert.equal(
    h.api.mediaGets().length,
    mediaGets,
    "recovery cannot read the saved media while an assignment is pending",
  );
  assert.equal(h.api.motionGets().length, motionGets);

  releasePut();
  await h.page.waitForFunction(
    (id) => document.querySelector('select[aria-label="Setup asset"]')?.value === id,
    assetId(1),
  );
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="media-pending"]') === null,
  );
  assert.equal(await h.outputs().locator('[data-role="motion-unresolved"]').count(), 1);
  assert.equal(await reconcileButton.isDisabled(), false);

  const recoveredMedia = waitsForGet(h, "/media");
  const recoveredMotion = waitsForGet(h, "/motion");
  await reconcileButton.click();
  await recoveredMedia;
  await recoveredMotion;
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="motion-unresolved"]') === null,
  );
  assert.equal(await mediaSelect(h, "Setup").inputValue(), assetId(1));
  assert.equal(await mediaSelect(h, "Hook").inputValue(), assetId(1));
});

// --- AC-15 ----------------------------------------------------------------

const webRoot = fileURLToPath(new URL("../", import.meta.url));
const nextBin = fileURLToPath(
  new URL("../../../node_modules/next/dist/bin/next", import.meta.url),
);

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

test(
  "AC-15: built Next forwards every creator motion action including clip Range and denies both worker routes",
  { timeout: 290000 },
  async () => {
    const rules = await nextConfig.rewrites();
    const motionRules = rules.filter((rule) => rule.source.includes("/motion"));
    assert.deepEqual(
      motionRules.map((rule) => rule.source).sort(),
      [
        "/api/ai/motion-plan",
        "/api/topics/:id/outputs/Video/revisions/:revisionId/motion",
        "/api/topics/:id/outputs/Video/revisions/:revisionId/motion/:jobId/choice",
        "/api/topics/:id/outputs/Video/revisions/:revisionId/motion/:jobId/clip",
        "/api/topics/:id/outputs/Video/revisions/:revisionId/motion/:jobId/source",
        "/api/topics/:id/outputs/Video/revisions/:revisionId/motion/still/:assetId",
      ],
    );
    for (const rule of motionRules) {
      assert.equal(rule.destination, rule.source.replace("/api", "http://127.0.0.1:8080"));
    }
    assert.equal(rules.some((rule) => rule.source.includes("motion-jobs")), false);

    const apiPort = await freePort();
    const webPort = await freePort();
    const apiLog = [];
    const api = createHttpServer((request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        apiLog.push({
          method: request.method,
          path: request.url,
          range: request.headers.range ?? null,
          body,
        });
        if (request.url.endsWith("/source")) {
          response.writeHead(200, {
            "content-type": "image/png",
            "cache-control": "no-store",
          });
          response.end(PNG_BYTES);
          return;
        }
        if (request.url.endsWith("/clip")) {
          const range = request.headers.range;
          if (typeof range === "string" && /^bytes=\d+-\d*$/.test(range)) {
            const [start, end] = range.replace("bytes=", "").split("-");
            const first = Number(start);
            const last = end === "" ? CLIP_BYTES.length - 1 : Number(end);
            response.writeHead(206, {
              "content-type": "video/mp4",
              "content-range": `bytes ${first}-${last}/${CLIP_BYTES.length}`,
              "accept-ranges": "bytes",
              "cache-control": "no-store",
            });
            response.end(CLIP_BYTES.subarray(first, last + 1));
            return;
          }
          response.writeHead(200, {
            "content-type": "video/mp4",
            "accept-ranges": "bytes",
            "cache-control": "no-store",
          });
          response.end(CLIP_BYTES);
          return;
        }
        response.writeHead(200, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        if (request.url.endsWith("/choice")) {
          response.end(JSON.stringify({ ret: 0, data: mediaView({ assets: [still(1)] }) }));
          return;
        }
        response.end(JSON.stringify({ ret: 0, data: { revisionId: REV, jobs: [job(1)] } }));
      });
    });
    await new Promise((resolve) => api.listen(apiPort, "127.0.0.1", resolve));
    const project = mkdtempSync(join(webRoot, ".next-motion-"));
    const studioProcess = { current: null };
    try {
      for (const entry of ["app", "proxy.ts", "next.config.mjs", "package.json", "tsconfig.json"]) {
        cpSync(join(webRoot, entry), join(project, entry), { recursive: true });
      }
      const env = { ...process.env, VEYRA_TEST_API_PORT: String(apiPort) };
      delete env.VEYRA_TEST_DIST_DIR;
      delete env.VEYRA_DATABASE_URL;
      const build = spawnSync(process.execPath, [nextBin, "build", "--webpack"], {
        cwd: project,
        env,
        encoding: "utf8",
      });
      assert.equal(build.status, 0, build.stdout + build.stderr);
      studioProcess.current = spawn(
        process.execPath,
        [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(webPort)],
        { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] },
      );
      let output = "";
      studioProcess.current.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
      studioProcess.current.stderr.setEncoding("utf8").on("data", (chunk) => (output += chunk));
      const base = `http://127.0.0.1:${webPort}`;
      const deadline = Date.now() + 60000;
      for (;;) {
        if (studioProcess.current.exitCode !== null) {
          throw new Error(`The isolated studio failed to start.\n${output}`);
        }
        try {
          const response = await fetch(base);
          if (response.ok) break;
        } catch {
          // Not listening yet.
        }
        if (Date.now() > deadline) {
          throw new Error(`The isolated studio did not answer in time.\n${output}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      const prefix = `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/motion`;
      const queue = {
        requestId: jobId(1),
        beat: "Hook",
        sourceAssetId: assetId(1),
        direction: DIRECTION,
        seed: 42,
        workflow: WORKFLOW,
        allowTransfer: true,
      };
      const selected = { action: "use", expectedAssetId: assetId(1) };

      const read = await fetch(`${base}/api${prefix}`);
      assert.equal(read.status, 200);
      assert.deepEqual(await read.json(), {
        ret: 0,
        data: { revisionId: REV, jobs: [job(1)] },
      });
      const queued = await fetch(`${base}/api${prefix}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(queue),
      });
      assert.equal(queued.status, 200);
      const source = await fetch(`${base}/api${prefix}/${jobId(1)}/source`);
      assert.equal(source.status, 200);
      assert.equal(source.headers.get("content-type"), "image/png");
      assert.equal(source.headers.get("cache-control"), "no-store");
      const clip = await fetch(`${base}/api${prefix}/${jobId(1)}/clip`, {
        headers: { range: "bytes=0-3" },
      });
      assert.equal(clip.status, 206);
      assert.equal(clip.headers.get("content-type"), "video/mp4");
      assert.equal(clip.headers.get("content-range"), `bytes 0-3/${CLIP_BYTES.length}`);
      assert.equal(
        Buffer.from(await clip.arrayBuffer()).toString("hex"),
        CLIP_BYTES.subarray(0, 4).toString("hex"),
      );
      const chosen = await fetch(`${base}/api${prefix}/${jobId(1)}/choice`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(selected),
      });
      assert.equal(chosen.status, 200);

      // The worker routes are not proxied: the API never sees them.
      for (const workerPath of [
        "/api/motion-jobs/claim",
        `/api/motion-jobs/${jobId(1)}/finish`,
      ]) {
        const response = await fetch(`${base}${workerPath}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        assert.equal(response.status, 404, workerPath);
      }

      assert.deepEqual(
        apiLog.map((entry) => `${entry.method} ${entry.path}`),
        [
          `GET ${prefix}`,
          `POST ${prefix}`,
          `GET ${prefix}/${jobId(1)}/source`,
          `GET ${prefix}/${jobId(1)}/clip`,
          `POST ${prefix}/${jobId(1)}/choice`,
        ],
      );
      assert.equal(apiLog[1].body, JSON.stringify(queue));
      assert.equal(apiLog[3].range, "bytes=0-3", "the clip Range reaches the API");
      assert.equal(apiLog[4].body, JSON.stringify(selected));
    } finally {
      studioProcess.current?.kill();
      await new Promise((resolve) => api.close(resolve));
      rmSync(project, { recursive: true, force: true });
    }
  },
);
