// Browser scenarios for US-004: preview the selected scene in a 9:16 frame
// with the Color, Simple and Documentary treatments, keyboard selection and
// responsive layout. Each scenario drives the built studio on a free loopback
// port with /api/topics requests answered by the shared fixture, using the
// saved File Format example as a complete draft.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  video,
  choice,
  revisionEntry,
  revisionView,
} from "./outputs-browser.mjs";
import { STORYBOARD_PREFIX } from "../app/storyboard.ts";

const payload =
  '{"style":"Color","scenes":[{"seconds":4,"line":"How much smaller?","caption":"Smaller?","note":""},{"seconds":6,"line":"Start with 1,000 KB.","caption":"1,000 KB","note":""},{"seconds":6,"line":"Convert to 600 KB.","caption":"600 KB","note":""},{"seconds":7,"line":"That saves 400 KB.","caption":"40% saved","note":"Pause"},{"seconds":7,"line":"Check the image quality.","caption":"Check quality","note":""}]}';
const encodedExample = `${STORYBOARD_PREFIX}${payload}`;

const SCENE_NAMES = ["Hook", "Setup", "Change", "Result", "Takeaway"];
const EXAMPLE_SCENES = JSON.parse(payload).scenes;

const revisionsPath = (topicId, kind) =>
  `/api/topics/${topicId}/outputs/${kind}/revisions`;

const waitForResponse = (page, topicId, kind, method = "GET") =>
  page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === revisionsPath(topicId, kind) &&
      response.request().method() === method
    );
  });

/** Open Outputs on one Video topic and wait for its first confirmed view. */
async function openVideoOutputs(t, options, topicId) {
  const harness = await studio(t, options);
  harness.page.setDefaultTimeout(10000);
  await harness.waitForCollection((options.active ?? []).map((topic) => topic.id));
  const loaded = waitForResponse(harness.page, topicId, "Video");
  await harness.openOutputs(topicId);
  await loaded;
  await harness.page.waitForFunction(() => {
    const root = document.querySelector('[data-role="outputs"]');
    return root !== null && !root.textContent?.includes("Loading revisions…");
  });
  return harness;
}

/** A Video topic whose saved head is the complete File Format example. */
async function openExample(t, { width = 1440 } = {}) {
  const topic = video(1, "Storyboard preview topic", "Color");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Video",
          version: 1,
          briefVersion: 1,
          text: encodedExample,
          revision: 401,
        }),
      ],
      choices: [choice(1)],
    }),
  };
  const h = await openVideoOutputs(t, { width, active: [topic], views }, topic.id);
  await editor(h).waitFor();
  return h;
}

const editor = (h) => h.outputs().locator('[data-role="storyboard-editor"]');
const treatment = (h) =>
  h.outputs().locator('[data-role="storyboard-treatment"]');
const seconds = (h) => h.outputs().locator('[data-role="scene-seconds"]');
const line = (h) => h.outputs().locator('[data-role="scene-line"]');
const caption = (h) => h.outputs().locator('[data-role="scene-caption"]');
const note = (h) => h.outputs().locator('[data-role="scene-note"]');
const frame = (h) => h.outputs().locator('[data-role="preview-frame"]');
const previewStep = (h) =>
  frame(h).locator('[data-role="preview-step"]');
const previewCaption = (h) =>
  frame(h).locator('[data-role="preview-caption"]');
const previewDuration = (h) =>
  frame(h).locator('[data-role="preview-duration"]');
const comparison = (h) =>
  frame(h).locator('[data-role="preview-comparison"]');
const footage = (h) => frame(h).locator('[data-role="preview-footage"]');

async function selectScene(h, name) {
  await h.outputs().getByRole("button", { name, exact: true }).click();
  await h
    .outputs()
    .locator(`[data-role="storyboard-scene"][data-scene="${name}"]`)
    .waitFor();
}

/** Wait until a re-render has committed the value a control was given. */
async function settled(h, role, value) {
  await h.page.waitForFunction(
    ([selector, expected]) =>
      document.querySelector(selector)?.value === expected,
    [`[data-role="${role}"]`, value],
  );
}

/** Read every field of every scene by visiting its tab. */
async function readAllScenes(h) {
  const read = {};
  for (const name of SCENE_NAMES) {
    await selectScene(h, name);
    read[name] = {
      seconds: await seconds(h).inputValue(),
      line: await line(h).inputValue(),
      caption: await caption(h).inputValue(),
      note: await note(h).inputValue(),
    };
  }
  return read;
}

// --- AC-1: selecting Result shows its caption -----------------------------

test("AC-1: selecting Result shows its current caption in the preview", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Result");
  await previewCaption(h).waitFor();
  assert.equal(
    (await previewStep(h).textContent()).trim(),
    "Result",
    "the preview names the selected beat",
  );
  assert.equal(
    (await previewCaption(h).textContent()).trim(),
    "40% saved",
    "the preview shows the selected beat's current caption",
  );
});

// --- AC-2: editing the caption updates the frame before Save --------------

test("AC-2: editing the Result caption updates the preview frame before Save", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Result");
  await previewCaption(h).waitFor();
  await caption(h).fill("Saves 400 KB");
  await settled(h, "scene-caption", "Saves 400 KB");
  await h.page.waitForFunction(
    () =>
      document.querySelector('[data-role="preview-caption"]')?.textContent ===
      "Saves 400 KB",
  );
  assert.equal(
    (await previewCaption(h).textContent()).trim(),
    "Saves 400 KB",
    "the frame follows the edited caption without a save",
  );
  assert.deepEqual(
    h.requests.filter((entry) => entry.method !== "GET"),
    [],
    "no revision write was issued for the caption edit",
  );
});

// --- AC-3: changing Result to 9 seconds updates the preview duration ------

test("AC-3: changing Result to 9 seconds updates its preview duration", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Result");
  await previewDuration(h).waitFor();
  assert.equal(
    (await previewDuration(h).textContent()).trim(),
    "7s",
    "the preview starts with the saved Result duration",
  );
  await seconds(h).fill("9");
  await settled(h, "scene-seconds", "9");
  await h.page.waitForFunction(
    () =>
      document
        .querySelector('[data-role="preview-duration"]')
        ?.getAttribute("data-seconds") === "9",
  );
  assert.equal(
    (await previewDuration(h).textContent()).trim(),
    "9s",
    "the preview duration follows the edited seconds",
  );
});

// --- AC-4: Color presents a distinct highlighted comparison card ----------

test("AC-4: Color presents the caption on a distinct highlighted comparison card", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Result");
  await comparison(h).waitFor();
  assert.equal(
    await comparison(h).locator('[data-role="preview-caption"]').count(),
    1,
    "the caption sits inside the comparison card",
  );
  assert.equal(
    (await comparison(h).textContent()).includes("40% saved"),
    true,
    "the comparison card carries the current caption",
  );
  const styles = await h.page.evaluate(() => {
    const read = (selector) => {
      const el = document.querySelector(selector);
      const style = getComputedStyle(el);
      return {
        background: style.backgroundColor,
        borderWidth: style.borderTopWidth,
        borderColor: style.borderTopColor,
      };
    };
    return {
      card: read('[data-role="preview-comparison"]'),
      frame: read('[data-role="preview-frame"]'),
    };
  });
  assert.notEqual(
    styles.card.background,
    styles.frame.background,
    "the comparison card has its own highlight fill",
  );
  assert.notEqual(
    styles.card.borderWidth,
    "0px",
    "the comparison card draws a border",
  );
});

// --- AC-5: Simple presents the heading above one caption, no artwork ------

test("AC-5: Simple presents the beat heading above a single caption without artwork", async (t) => {
  const h = await openExample(t);
  await treatment(h).selectOption("Simple");
  await h.page.waitForFunction(
    () =>
      document.querySelector('[data-role="preview-frame"]')?.dataset
        .treatment === "Simple",
  );
  await selectScene(h, "Result");
  await previewStep(h).waitFor();
  assert.equal(
    (await previewStep(h).textContent()).trim(),
    "Result",
    "the beat heading names the selected scene",
  );
  assert.equal(
    await frame(h).locator('[data-role="preview-caption"]').count(),
    1,
    "Simple shows exactly one caption",
  );
  assert.equal(
    (await previewCaption(h).textContent()).trim(),
    "40% saved",
    "the single caption is the current caption",
  );
  const order = await frame(h).evaluate((el) => {
    const heading = el.querySelector('[data-role="preview-step"]');
    const cap = el.querySelector('[data-role="preview-caption"]');
    return Boolean(
      heading.compareDocumentPosition(cap) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
  assert.equal(order, true, "the heading precedes the caption");
  assert.equal(
    await frame(h).locator("img, svg, canvas, [data-role='preview-artwork']").count(),
    0,
    "Simple renders no artwork",
  );
  assert.equal(
    await comparison(h).count(),
    0,
    "Simple does not render the Color comparison card",
  );
});

// --- AC-6: Documentary labels a footage placeholder -----------------------

test("AC-6: Documentary shows an explicitly labeled footage placeholder", async (t) => {
  const h = await openExample(t);
  await treatment(h).selectOption("Documentary");
  await footage(h).waitFor();
  assert.equal(await footage(h).isVisible(), true, "the placeholder is visible");
  const text = (await footage(h).textContent()).trim();
  assert.match(
    text,
    /footage placeholder/i,
    `the placeholder is explicitly labeled: ${text}`,
  );
  assert.equal(
    await frame(h).locator('[data-role="preview-caption"]').count(),
    1,
    "the creator's caption stays visible beside the placeholder",
  );
});

// --- AC-7: switching treatments preserves the draft scene values ----------

test("AC-7: switching through all treatments preserves the draft scene values", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Result");
  await line(h).fill("That saves 400 KB in total.");
  await caption(h).fill("400 KB saved");
  await note(h).fill("Pause on the number");
  await seconds(h).fill("9");
  await settled(h, "scene-seconds", "9");

  const before = await readAllScenes(h);
  assert.deepEqual(before.Result, {
    seconds: "9",
    line: "That saves 400 KB in total.",
    caption: "400 KB saved",
    note: "Pause on the number",
  });

  for (const style of ["Simple", "Documentary", "Color"]) {
    await treatment(h).selectOption(style);
    await h.page.waitForFunction(
      (expected) =>
        document.querySelector('[data-role="preview-frame"]')?.dataset
          .treatment === expected,
      style,
    );
    assert.equal(
      await treatment(h).inputValue(),
      style,
      `the treatment is ${style}`,
    );
    assert.deepEqual(
      await readAllScenes(h),
      before,
      `switching to ${style} preserves every draft scene value`,
    );
  }
});

// --- AC-8: the frame keeps a 9:16 ratio at 390 and 1280 -------------------

test("AC-8: at 390 and 1280 CSS pixels the frame height is within two pixels of width times 16/9", async (t) => {
  for (const width of [390, 1280]) {
    const h = await openExample(t, { width });
    await frame(h).waitFor();
    const size = await frame(h).evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    });
    assert.ok(size.width > 0, `the frame has a width at ${width}px`);
    const expected = size.width * (16 / 9);
    assert.ok(
      Math.abs(size.height - expected) <= 2,
      `at ${width}px the frame measured ${size.height}px high for ${size.width}px wide (expected ${expected})`,
    );
  }
});

// --- AC-9: at 390 the frame stacks below the scene editor -----------------

test("AC-9: at 390 pixels the frame stacks below the scene editor", async (t) => {
  const h = await openExample(t, { width: 390 });
  await frame(h).waitFor();
  const geometry = await h.page.evaluate(() => {
    const box = (selector) => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    };
    return {
      editor: box('[data-role="storyboard-editor"]'),
      scene: box('[data-role="storyboard-scene"]'),
      frame: box('[data-role="preview-frame"]'),
    };
  });
  assert.ok(
    geometry.frame.top >= geometry.editor.bottom - 1,
    `the frame starts below the editor at 390px: ${JSON.stringify(geometry)}`,
  );
  assert.ok(
    geometry.frame.top >= geometry.scene.bottom - 1,
    `the frame starts below the scene fields at 390px: ${JSON.stringify(geometry)}`,
  );
});

// --- AC-10: a long unbroken caption causes no page overflow at 390 --------

test("AC-10: a long unbroken caption causes no horizontal page overflow at 390 pixels", async (t) => {
  const h = await openExample(t, { width: 390 });
  await selectScene(h, "Result");
  const long = `Unbroken${"W".repeat(220)}`;
  await caption(h).fill(long);
  await settled(h, "scene-caption", long);
  await h.page.waitForFunction(
    (expected) =>
      document.querySelector('[data-role="preview-caption"]')?.textContent ===
      expected,
    long,
  );
  const measured = await h.page.evaluate(() => {
    const captionEl = document.querySelector('[data-role="preview-caption"]');
    const rect = captionEl.getBoundingClientRect();
    return {
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      captionScroll: captionEl.scrollWidth,
      captionClient: captionEl.clientWidth,
      captionRight: rect.right,
      captionLeft: rect.left,
    };
  });
  assert.ok(
    measured.document <= measured.viewport,
    `document width ${measured.document} exceeds the ${measured.viewport}px viewport`,
  );
  assert.ok(
    measured.body <= measured.viewport,
    `body width ${measured.body} exceeds the ${measured.viewport}px viewport`,
  );
  assert.ok(
    measured.captionScroll <= measured.captionClient,
    `the caption wraps inside the frame: ${measured.captionScroll} > ${measured.captionClient}`,
  );
  assert.ok(
    measured.captionLeft >= 0 && measured.captionRight <= measured.viewport,
    `the caption stays inside the viewport: ${JSON.stringify(measured)}`,
  );
});

// --- AC-11: keyboard navigation selects Takeaway --------------------------

test("AC-11: keyboard navigation can select Takeaway", async (t) => {
  const h = await openExample(t);
  const tabs = h.outputs().locator('[data-role="storyboard-scene-tab"]');
  await tabs.first().focus();
  for (let step = 0; step < 4; step += 1) {
    await h.page.keyboard.press("Tab");
  }
  const focused = await h.page.evaluate(
    () => document.activeElement?.getAttribute("data-scene") ?? null,
  );
  assert.equal(focused, "Takeaway", "Tab reaches the Takeaway scene tab");
  await h.page.keyboard.press("Enter");
  await h
    .outputs()
    .locator('[data-role="storyboard-scene"][data-scene="Takeaway"]')
    .waitFor();
  assert.equal(
    await h
      .outputs()
      .locator('[data-role="storyboard-scene"]')
      .getAttribute("data-scene"),
    "Takeaway",
    "keyboard activation selects the Takeaway scene",
  );
  assert.equal(
    await h
      .outputs()
      .locator('[data-role="storyboard-scene-tab"][data-scene="Takeaway"]')
      .getAttribute("aria-pressed"),
    "true",
    "the Takeaway tab reports the selection",
  );
  assert.equal(
    (await previewStep(h).textContent()).trim(),
    "Takeaway",
    "the preview follows the keyboard selection",
  );
});

// --- AC-12: keyboard navigation selects Documentary -----------------------

test("AC-12: keyboard navigation can select Documentary", async (t) => {
  const h = await openExample(t);
  const tabs = h.outputs().locator('[data-role="storyboard-scene-tab"]');
  await tabs.first().focus();
  await h.page.keyboard.press("Shift+Tab");
  const focusedRole = await h.page.evaluate(
    () => document.activeElement?.getAttribute("data-role") ?? null,
  );
  assert.equal(
    focusedRole,
    "storyboard-treatment",
    "Shift+Tab from the scene tabs reaches the treatment control",
  );
  await h.page.keyboard.press("d");
  await h.page.waitForFunction(
    () =>
      document.querySelector('[data-role="storyboard-treatment"]')?.value ===
      "Documentary",
  );
  assert.equal(
    await treatment(h).inputValue(),
    "Documentary",
    "keyboard navigation selects Documentary",
  );
  await h.page.waitForFunction(
    () =>
      document.querySelector('[data-role="preview-frame"]')?.dataset
        .treatment === "Documentary",
  );
  await footage(h).waitFor();
  assert.equal(
    await footage(h).isVisible(),
    true,
    "the Documentary frame follows the keyboard selection",
  );
});

// --- AC-13: an HTML-like caption appears as literal text ------------------

test("AC-13: an HTML-like caption appears as literal text in the preview", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Result");
  const html = '<b data-probe="1">Bold</b><img src=x onerror="window.__previewXss=1">';
  await caption(h).fill(html);
  await settled(h, "scene-caption", html);
  await h.page.waitForFunction(
    (expected) =>
      document.querySelector('[data-role="preview-caption"]')?.textContent ===
      expected,
    html,
  );
  assert.equal(
    await previewCaption(h).textContent(),
    html,
    "the caption reads exactly as typed",
  );
  const injected = await frame(h).evaluate((el) => ({
    bold: el.querySelectorAll("b").length,
    images: el.querySelectorAll("img").length,
    children: el.querySelector('[data-role="preview-caption"]').children.length,
  }));
  assert.deepEqual(
    injected,
    { bold: 0, images: 0, children: 0 },
    "the preview interprets no markup",
  );
  assert.equal(
    await h.page.evaluate(() => window.__previewXss),
    undefined,
    "no inline handler ran",
  );
});

// --- AC-14: changing treatment issues no network write --------------------

test("AC-14: changing treatment issues no network write", async (t) => {
  const h = await openExample(t);
  const writes = [];
  h.page.on("request", (request) => {
    if (request.method() !== "GET") {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  for (const style of ["Simple", "Documentary", "Color"]) {
    await treatment(h).selectOption(style);
    await h.page.waitForFunction(
      (expected) =>
        document.querySelector('[data-role="preview-frame"]')?.dataset
          .treatment === expected,
      style,
    );
  }
  await h.page.waitForTimeout(300);
  assert.deepEqual(writes, [], "changing treatment sends no write at all");
  assert.deepEqual(
    h.requests.filter((entry) => entry.method !== "GET"),
    [],
    "changing treatment sends no revision request",
  );
});
