// Browser scenarios for US-006: per-slot media choices, confirmed readiness and
// the missing-media checklist on the saved Video head. Media requests are
// consumed by the intercept callback; outputs-browser.mjs is not modified.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  video,
  both,
  post,
  choice,
  ok,
  httpError,
  revisionId,
  revisionEntry,
  revisionView,
  approved,
} from "./outputs-browser.mjs";
import { STORYBOARD_PREFIX } from "../app/storyboard.ts";

const payload =
  '{"style":"Color","scenes":[{"seconds":4,"line":"Why?","caption":"Why","note":""},{"seconds":6,"line":"Start.","caption":"Start","note":""},{"seconds":6,"line":"Change.","caption":"Change","note":""},{"seconds":7,"line":"Result.","caption":"Result","note":""},{"seconds":7,"line":"Takeaway.","caption":"Take","note":""}]}';
const board = `${STORYBOARD_PREFIX}${payload}`;
const SLOTS = ["Hook", "Setup", "Change", "Result", "Takeaway", "Audio"];
const VISUALS = SLOTS.slice(0, 5);
const REV = revisionId(401);
const mediaPath = (topicId, rev = REV) =>
  `/api/topics/${topicId}/outputs/Video/revisions/${rev}/media`;

const asset = (id, mime = "image/png", over = {}) => ({
  id,
  name: `${id}.bin`,
  mime,
  size: 8,
  rights: "Original work",
  ...over,
});
const view = (assets, slots = {}, rev = REV) => ({
  revisionId: rev,
  assets,
  slots: { ...Object.fromEntries(SLOTS.map((s) => [s, null])), ...slots },
});
const full = Object.fromEntries(VISUALS.map((s) => [s, "A"]));
const library = [
  asset("A"),
  asset("B", "image/jpeg"),
  asset("C", "video/mp4"),
  asset("W", "audio/wav"),
];

function videoView(topic, text = board) {
  return revisionView(topic.id, "Video", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Video",
        version: 1,
        briefVersion: 1,
        text,
        revision: 401,
        editorial: approved(),
      }),
    ],
    choices: [choice(1)],
  });
}

function mediaIntercept(state) {
  return async ({ route, request, url }) => {
    if (!url.pathname.endsWith("/media")) return false;
    const method = request.method();
    state.log.push({ method, path: url.pathname, body: request.postData() });
    await route.fulfill(await (method === "GET" ? state.get : state.put)({ url }));
    return true;
  };
}
const newState = (o = {}) => ({
  log: [],
  get: () => ok(view([asset("A")], { Hook: "A" })),
  put: () => ok(view([asset("A")], { Hook: "A" })),
  ...o,
});

async function open(t, topic, state, extra = {}) {
  const h = await studio(t, {
    active: [topic],
    views: { [`${topic.id}:Video`]: extra.view ?? videoView(topic) },
    intercept: mediaIntercept(state),
    ...extra.opts,
  });
  h.page.setDefaultTimeout(10000);
  await h.waitForCollection([topic.id]);
  await h.openOutputs(topic.id);
  await h.page.waitForSelector('[data-role="saved-review"]');
  await h.page.locator('[data-role="media-open"]').click();
  await h.page.locator('[data-role="media-slots"], [data-role="media-unknown"]').first().waitFor();
  return h;
}
const slot = (h, name) => h.page.locator(`[data-role="media-slot"][data-slot="${name}"]`);
const confirm = (h, name) => slot(h, name).locator('[data-role="media-confirm"]');
const select = (h, name) => slot(h, name).locator("select");
const puts = (s) => s.log.filter((e) => e.method === "PUT");
const settled = (h) =>
  h.page.waitForFunction(() => !document.querySelector('[data-role="media-pending"]'));

test("AC-1: example view lists Setup..Takeaway missing in beat order", async (t) => {
  const topic = video(21, "Example");
  const h = await open(t, topic, newState());
  assert.deepEqual(
    await h.page.locator('[data-role="media-missing-slot"]').allTextContents(),
    ["Setup", "Change", "Result", "Takeaway"],
  );
  assert.equal(await h.page.locator('[data-role="media-ready"]').count(), 0);
  assert.deepEqual(
    await h.page.locator('[data-role="media-slot"]').evaluateAll((els) => els.map((e) => e.dataset.slot)),
    SLOTS,
  );
});

test("AC-2, AC-3: visual selectors offer image/video only; Audio only WAV", async (t) => {
  const topic = video(22, "Options");
  const h = await open(t, topic, newState({ get: () => ok(view(library)) }));
  for (const name of VISUALS) {
    assert.deepEqual(await select(h, name).locator("option").evaluateAll((o) => o.map((x) => x.value)), ["", "A", "B", "C"]);
  }
  assert.deepEqual(await select(h, "Audio").locator("option").evaluateAll((o) => o.map((x) => x.value)), ["", "W"]);
});

test("same-name imports link each selector option to its rights and identifier", async (t) => {
  const assets = ["Personal", "Licensed"].map((rights, index) =>
    asset(`import-${index}`, "image/png", { name: "same.png", rights }),
  );
  const h = await open(t, video(35, "Duplicates"), newState({ get: () => ok(view(assets)) }));
  for (const { id, rights } of assets) {
    const row = h.page.locator('[data-role="media-asset"]').filter({ hasText: rights });
    assert.ok((await row.innerText()).includes(id));
    const label = await select(h, "Hook").locator(`option[value="${id}"]`).innerText();
    assert.ok(label.includes(id) && label.includes(rights));
  }
});

test("confirming Hook retains the independent Setup proposal", async (t) => {
  const state = newState({
    get: () => ok(view(library)),
    put: () => ok(view(library, { Hook: "B" })),
  });
  const h = await open(t, video(36, "Proposals"), state);
  await select(h, "Hook").selectOption("B");
  await select(h, "Setup").selectOption("C");
  await confirm(h, "Hook").click();
  await settled(h);
  assert.equal(await select(h, "Setup").inputValue(), "C");
  assert.equal(await h.page.locator('[data-role="media-missing-slot"][data-slot="Setup"]').count(), 1);
  await confirm(h, "Setup").click();
  await settled(h);
  assert.equal(puts(state)[1].body, '{"slot":"Setup","assetId":"C"}');
});

test("AC-4: choosing A for Hook and confirming sends exactly the example PUT", async (t) => {
  const topic = video(23, "Put");
  const state = newState({
    get: () => ok(view(library, { ...full, Hook: null })),
    put: () => ok(view(library, full)),
  });
  const h = await open(t, topic, state);
  await select(h, "Hook").selectOption("A");
  assert.equal(await h.page.locator('[data-role="media-ready"]').count(), 0);
  await confirm(h, "Hook").click();
  await settled(h);
  assert.equal(await select(h, "Hook").inputValue(), "A");
  assert.equal(await h.page.locator('[data-role="media-ready"]').count(), 1);
  assert.deepEqual(state.log.map((e) => e.method), ["GET", "PUT"]);
  assert.equal(puts(state).length, 1);
  assert.equal(puts(state)[0].path, mediaPath(topic.id));
  assert.equal(puts(state)[0].body, '{"slot":"Hook","assetId":"A"}');
});

test("AC-5: clearing Audio sends a null assetId", async (t) => {
  const topic = video(24, "Clear");
  const state = newState({
    get: () => ok(view(library, { ...full, Audio: "W" })),
    put: () => ok(view(library, full)),
  });
  const h = await open(t, topic, state);
  assert.equal(await select(h, "Audio").inputValue(), "W");
  await slot(h, "Audio").locator('[data-role="media-clear"]').click();
  await settled(h);
  assert.equal(puts(state)[0].body, '{"slot":"Audio","assetId":null}');
  assert.equal(await select(h, "Audio").inputValue(), "");
  assert.deepEqual(state.log.map((e) => e.method), ["GET", "PUT"]);
});

test("AC-6, AC-7: pending PUT blocks a second one and withholds Media ready", async (t) => {
  const topic = video(25, "Pending");
  let release;
  const gate = new Promise((r) => (release = r));
  const state = newState({
    get: () => ok(view(library, full)),
    put: async () => {
      await gate;
      return ok(view(library, full));
    },
  });
  const h = await open(t, topic, state);
  assert.equal(await h.page.locator('[data-role="media-ready"]').count(), 1);
  await select(h, "Hook").selectOption("B");
  await h.page.evaluate(() => {
    const b = document.querySelector('[data-slot="Hook"] [data-role="media-confirm"]');
    b.click();
    b.click();
  });
  await h.page.locator('[data-role="media-pending"]').waitFor();
  await confirm(h, "Hook").click({ force: true, timeout: 500 }).catch(() => {});
  assert.equal(await h.page.locator('[data-role="media-ready"]').count(), 0);
  release();
  await settled(h);
  assert.equal(puts(state).length, 1);
  assert.equal(await h.page.locator('[data-role="media-ready"]').count(), 1);
});

test("AC-8: five valid visuals and null Audio shows Media ready", async (t) => {
  const topic = video(26, "Ready");
  const h = await open(t, topic, newState({ get: () => ok(view(library, full)) }));
  assert.equal(await h.page.locator('[data-role="media-ready"]').count(), 1);
  assert.equal(await h.page.locator('[data-role="media-missing"]').count(), 0);
});

test("AC-9: unresolved or mistyped populated slots block and name the slot", async (t) => {
  const cases = [
    [{ ...full, Setup: "ZZ" }, "Setup"],
    [{ ...full, Result: "W" }, "Result"],
    [{ ...full, Audio: "ZZ" }, "Audio"],
    [{ ...full, Audio: "A" }, "Audio"],
  ];
  for (const [slots, name] of cases) {
    const topic = video(27, "Missing");
    const h = await open(t, topic, newState({ get: () => ok(view(library, slots)) }));
    assert.deepEqual(await h.page.locator('[data-role="media-missing-slot"]').allTextContents(), [name]);
    assert.equal(await h.page.locator('[data-role="media-ready"]').count(), 0);
  }
});

test("AC-10: failed, malformed or mismatched responses are unknown with Refresh", async (t) => {
  const bad = [
    () => httpError(500),
    () => ({ status: 200, contentType: "application/json", body: "nope" }),
    () => ok(view(library, full, revisionId(999))),
    () => ok(view([asset("A"), asset("A")])),
    () => ok({ revisionId: REV, assets: [], slots: {} }),
  ];
  for (const get of bad) {
    const h = await open(t, video(28, "Bad get"), newState({ get }));
    assert.equal(await h.page.locator('[data-role="media-unknown"]').count(), 1);
    assert.equal(await h.page.locator('[data-role="media-ready"]').count(), 0);
    assert.equal(await h.page.locator('[data-role="media-refresh"]').count(), 1);
  }
  for (const put of [() => ok(view(library, full), 202), () => ({ status: 200, contentType: "application/json", body: JSON.stringify({ ret: 0, data: view(library, full), extra: 1 }) }), () => httpError(500), () => ok(view(library, full, revisionId(999))), () => ({ status: 200, contentType: "application/json", body: "{" })]) {
    const state = newState({ get: () => ok(view(library, full)), put });
    const h = await open(t, video(28, "Bad put"), state);
    await select(h, "Hook").selectOption("B");
    await confirm(h, "Hook").click();
    await h.page.locator('[data-role="media-unknown"]').waitFor();
    assert.equal(await h.page.locator('[data-role="media-ready"]').count(), 0);
    assert.equal(await h.page.locator('[data-role="media-refresh"]').count(), 1);
    assert.equal(puts(state).length, 1);
  }
});

test("AC-11: Refresh after a lost PUT restores selections from the R view", async (t) => {
  const topic = video(29, "Lost");
  let committed = false;
  const state = newState({
    get: () => ok(view(library, committed ? { ...full, Hook: "B" } : full)),
    put: () => {
      committed = true;
      return httpError(500);
    },
  });
  const h = await open(t, topic, state);
  await select(h, "Hook").selectOption("B");
  await confirm(h, "Hook").click();
  await h.page.locator('[data-role="media-unknown"]').waitFor();
  await h.page.locator('[data-role="media-refresh"]').click();
  await h.page.locator('[data-role="media-ready"]').waitFor();
  assert.equal(await select(h, "Hook").inputValue(), "B");
  assert.equal(puts(state).length, 1);
});

test("AC-11: Refresh after a lost PUT that did not commit restores the prior selection", async (t) => {
  const topic = video(34, "Lost uncommitted");
  const state = newState({
    get: () => ok(view(library, full)),
    put: () => httpError(500),
  });
  const h = await open(t, topic, state);
  await select(h, "Hook").selectOption("B");
  await confirm(h, "Hook").click();
  await h.page.locator('[data-role="media-unknown"]').waitFor();
  await h.page.locator('[data-role="media-refresh"]').click();
  await h.page.locator('[data-role="media-ready"]').waitFor();
  assert.equal(await select(h, "Hook").inputValue(), "A");
});

test("AC-12: a delayed response for R cannot mark the next saved revision ready", async (t) => {
  const topic = video(30, "Stale");
  let release;
  const gate = new Promise((r) => (release = r));
  const state = newState({
    get: async () => {
      await gate;
      return ok(view(library, full));
    },
  });
  const h = await studio(t, {
    active: [topic],
    views: { [`${topic.id}:Video`]: videoView(topic) },
    intercept: mediaIntercept(state),
  });
  h.page.setDefaultTimeout(10000);
  await h.waitForCollection([topic.id]);
  await h.openOutputs(topic.id);
  await h.page.waitForSelector('[data-role="saved-review"]');
  await h.page.locator('[data-role="media-open"]').click();
  await h.page.locator('[data-role="media-pending"]').waitFor();
  await h.outputs().locator('[data-role="storyboard-scene-tab"][data-scene="Hook"]').click();
  await h.outputs().locator('[data-role="scene-line"]').fill("Changed line");
  const saved = h.page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/outputs/Video/revisions"));
  await h.outputs().locator('[data-role="outputs-save"]').click();
  await saved;
  await h.page.waitForFunction(
    (old) => document.querySelector('[data-role="media-library"]')?.dataset.revisionId !== old,
    REV,
  );
  release();
  await h.page.waitForTimeout(300);
  assert.equal(await h.page.locator('[data-role="media-ready"]').count(), 0);
  assert.equal(await h.page.locator('[data-role="media-slots"]').count(), 0);
});

test("AC-13: assigning while editing keeps unsaved Video text", async (t) => {
  const topic = video(31, "Editing");
  const h = await open(t, topic, newState());
  await h.outputs().locator('[data-role="storyboard-scene-tab"][data-scene="Hook"]').click();
  const line = h.outputs().locator('[data-role="scene-line"]');
  await line.fill("Unsaved line");
  await select(h, "Hook").selectOption("A");
  await confirm(h, "Hook").click();
  await settled(h);
  assert.equal(await line.inputValue(), "Unsaved line");
});

test("AC-14: on Both an assignment leaves the approved Post download available", async (t) => {
  const topic = both(32, "Both");
  const state = newState();
  const postView = revisionView(topic.id, "Post", {
    history: [revisionEntry({ topicId: topic.id, kind: "Post", version: 1, briefVersion: 1, text: "# Post", revision: 2, editorial: approved() })],
    choices: [choice(1)],
  });
  const h = await studio(t, {
    active: [topic],
    views: { [`${topic.id}:Post`]: postView, [`${topic.id}:Video`]: videoView(topic) },
    intercept: mediaIntercept(state),
  });
  h.page.setDefaultTimeout(10000);
  await h.waitForCollection([topic.id]);
  await h.openOutputs(topic.id);
  await h.page.waitForSelector('[data-role="saved-review"]');
  await h.outputs().locator('[data-role="outputs-kinds"] button', { hasText: /^Video$/ }).click();
  await h.page.locator('[data-role="media-open"]').click();
  await h.page.locator('[data-role="media-slots"]').waitFor();
  await select(h, "Hook").selectOption("A");
  await confirm(h, "Hook").click();
  await settled(h);
  assert.equal(puts(state).length, 1);
  await h.outputs().locator('[data-role="outputs-kinds"] button', { hasText: /^Post$/ }).click();
  await h.outputs().getByRole("button", { name: "Markdown", exact: true }).waitFor();
});

test("AC-15: at 375px keyboard users reach and confirm Takeaway without horizontal scroll", async (t) => {
  const topic = video(33, "Narrow");
  const assets = [...library, asset("long", "image/png", {
    name: "x".repeat(116) + ".png", rights: "r".repeat(500),
  })];
  const state = newState({ get: () => ok(view(assets, full)) });
  const h = await open(t, topic, state, { opts: { width: 375, height: 800 } });
  const dialog = h.page.locator("dialog.outputting[open]");
  assert.equal(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  // Follow the actual tab order from opening the library, including Result.
  const preceding = slot(h, "Result").locator('[data-role="media-clear"]:focus');
  for (let i = 0; i < 100 && !(await preceding.count()); i++) {
    await h.page.keyboard.press("Tab");
  }
  assert.equal(await preceding.count(), 1);
  await h.page.keyboard.press("Tab");
  assert.equal(await select(h, "Takeaway").evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const bounds = el.closest("dialog").getBoundingClientRect();
    return el.matches(":focus-visible") && getComputedStyle(el).outlineStyle !== "none" &&
      rect.top >= bounds.top && rect.bottom <= bounds.bottom;
  }), true);
  await h.page.keyboard.type("B");
  assert.equal(await select(h, "Takeaway").inputValue(), "B");
  await h.page.keyboard.press("Tab");
  const label = await h.page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  assert.equal(label, "Confirm Takeaway selection");
  await h.page.keyboard.press("Enter");
  await settled(h);
  assert.equal(puts(state)[0].body, '{"slot":"Takeaway","assetId":"B"}');
  assert.equal(
    await h.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
});
