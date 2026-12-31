// After bun run build. Synthetic data only, no API or external network.
import test from "node:test";
import assert from "node:assert/strict";
import {
  both,
  choice,
  httpError,
  ok,
  post,
  revisionEntry,
  revisionView,
  studio,
  studioBase,
} from "./outputs-browser.mjs";

const topic = both(61, "How much space does WebP save?", "Color");
const text =
  "VeyraStoryboard/1\n" +
  JSON.stringify({
    style: "Color",
    scenes: [4, 6, 6, 7, 7].map((seconds, i) => ({
      seconds,
      line: "Line " + i,
      caption: "Caption " + i,
      note: "",
    })),
  });
const saved = revisionEntry({
  topicId: topic.id,
  kind: "Video",
  version: 1,
  briefVersion: 1,
  text,
});
const revision = saved.revision.id;
const output = (version, status) => ({ version, status, needsReview: false });
const progress = (changes = {}) => ({
  id: topic.id,
  hasSource: true,
  verified: true,
  brief: 2,
  Post: output(3, "In review"),
  Video: { ...output(1, "Approved"), storyboard: true, previewReady: true },
  ...changes,
});
const job = {
  id: "88888888-8888-4888-8888-888888888888",
  topicId: topic.id,
  revisionId: revision,
  state: "ready",
};
function world(changes = {}) {
  return {
    row: progress(),
    research: {
      sources: [{ id: "a" }, { id: "b" }, { id: "c" }],
      claims: [
        { id: "1", status: "verified" },
        { id: "2", status: "verified" },
        { id: "3", status: "open" },
      ],
    },
    previews: {
      visuals: ["a", "b", "c", "d", null],
      visualMimes: Array(5).fill("image/png"),
      audioId: null,
      selected: Array(5).fill(null),
      latest: job,
      lastReady: job,
    },
    narration: { takes: [{ id: "t", state: "ready", beat: "Hook" }] },
    review: {
      topicId: topic.id,
      revisionId: revision,
      jobId: job.id,
      decision: null,
      canDecide: true,
      canExport: false,
      blockedBy: null,
    },
    ...changes,
  };
}
async function open(t, data, options = {}) {
  const paths = [];
  const list = options.archived ? { archived: [topic] } : { active: [topic] };
  const h = await studio(t, {
    ...list,
    views: {
      [topic.id + ":Video"]: revisionView(topic.id, "Video", {
        history: data.history ?? [saved],
        choices: [choice(1)],
      }),
    },
    width: options.width ?? 1440,
    async intercept({ route, request, url }) {
      paths.push(request.method() + " " + url.pathname);
      if (url.pathname.endsWith("/studio/current")) await data.beforeCurrent;
      const end = url.pathname.split("/").at(-1);
      const body =
        end === "topic-progress"
          ? data.row && [data.row]
          : {
              research: data.research,
              previews: data.previews,
              narration: data.narration,
              current: data.current,
              review: data.review,
            }[end];
      if (body === undefined) return false;
      await route.fulfill(body === null ? httpError(503) : ok(body));
      return true;
    },
  });
  await h.page.goto(
    studioBase() +
      "/?topic=" +
      topic.id +
      (options.archived ? "&archive=1" : ""),
  );
  await h.detail().waitFor();
  return { ...h, paths };
}
const list = (page) => page.getByRole("list", { name: "Topic stages" });
/** Wait for one row to say exactly this, so no check reads a half-loaded page. */
const says = (page, name, detail, state) =>
  page.waitForFunction(
    ([stage, contents, status]) => {
      const button = [...document.querySelectorAll(".pipeline button")].find(
        (el) => el.getAttribute("aria-label") === stage,
      );
      return (
        button?.querySelector("[data-part=detail]")?.textContent === contents &&
        (button.querySelector("[data-part=state]")?.textContent ?? null) ===
          status
      );
    },
    [name, detail, state],
  );

test("the overview lists every stage with its contents and state", async (t) => {
  const { page, paths, button } = await open(t, world());
  for (const [name, detail, state] of [
    ["Research", "3 sources, 2 verified claims", "Ready"],
    ["Brief", "Brief 2 confirmed", "Ready"],
    ["Post", "Revision 3", "Needs review"],
    ["Storyboard", "Revision 1, 5 scenes, 30 seconds", "Approved"],
    ["Media", "4 of 5 scenes have media", "In progress"],
    ["Narration", "1 take to listen to", "In progress"],
    ["Preview", "Cut ready to watch", "Needs review"],
  ])
    await says(page, name, detail, state);
  assert.equal(await list(page).getByRole("listitem").count(), 7);
  assert.equal(await page.locator(".topic-page .progress-card").count(), 0);
  assert.equal(await page.locator(".topic-grid").count(), 0);
  // The name stays short. Contents and state are the button's description.
  const described = await button("Media").evaluate((el) =>
    el
      .getAttribute("aria-describedby")
      .split(" ")
      .map((id) => document.getElementById(id).textContent),
  );
  assert.deepEqual(described, ["4 of 5 scenes have media", "In progress"]);
  assert.ok(paths.every((p) => p.startsWith("GET ")));
  await button("Media").click();
  await page.waitForFunction(() => location.search.includes("section=media"));
});

test("a new topic says what is missing", async (t) => {
  const { page } = await open(
    t,
    world({
      row: progress({
        hasSource: false,
        verified: false,
        brief: null,
        Post: null,
        Video: null,
      }),
      research: { sources: [], claims: [] },
      history: [],
    }),
  );
  await says(page, "Research", "No sources yet", "Not started");
  await says(page, "Brief", "Not confirmed yet", "Not started");
  await says(page, "Post", "No post yet", "Not started");
  await says(page, "Storyboard", "No storyboard yet", "Not started");
  for (const name of ["Media", "Narration", "Preview"])
    await says(page, name, "Needs a saved storyboard", "Not started");
});

test("one failed read leaves the other stages alone and can be retried", async (t) => {
  const data = world({ previews: null });
  const { page, button } = await open(t, data);
  await says(page, "Media", "Could not check", null);
  await says(page, "Preview", "Could not check", null);
  await says(page, "Research", "3 sources, 2 verified claims", "Ready");
  await says(
    page,
    "Storyboard",
    "Revision 1, 5 scenes, 30 seconds",
    "Approved",
  );
  data.previews = world().previews;
  await button("Retry").click();
  await says(page, "Media", "4 of 5 scenes have media", "In progress");
  await button("Retry").waitFor({ state: "detached" });
});

test("a failed progress read can be retried from the list", async (t) => {
  const data = world({ row: null });
  const { page, button } = await open(t, data);
  await says(page, "Brief", "Could not check", null);
  await says(page, "Post", "Could not check", null);
  await says(page, "Research", "3 sources, 2 verified claims", "Ready");
  data.row = progress();
  await button("Retry").click();
  await says(page, "Brief", "Brief 2 confirmed", "Ready");
  await says(page, "Post", "Revision 3", "Needs review");
  await button("Retry").waitFor({ state: "detached" });
});

test("the list follows a draft run that changes on the same page", async (t) => {
  const blocked = { eligible: false, blockedBy: "approval" };
  const run = {
    topicId: topic.id,
    runId: "77777777-7777-4777-8777-000000000061",
    version: 3,
    format: "Both",
    status: "running",
    stages: [],
    reason: null,
    nextAction: null,
    usage: { completions: 0, remaining: 8 },
    candidates: { brief: null, post: null, video: null },
    citations: [],
    files: [],
    eligibility: { post: blocked, video: blocked, both: blocked },
    worker: null,
  };
  const data = world({
    current: run,
    row: progress({ Post: null }),
    research: { sources: [], claims: [] },
  });
  const { page } = await open(t, data);
  await says(page, "Post", "No post yet", "Not started");
  await says(page, "Research", "No sources yet", "Not started");
  data.row = progress({ Post: output(1, "Draft") });
  data.research = world().research;
  data.current = { ...run, version: 4 };
  // No focus change here: the run panel's own polling reports the new version.
  await says(page, "Post", "Revision 1", "Draft");
  await says(page, "Research", "3 sources, 2 verified claims", "Ready");
});

test("an unsaved draft run shows on its stages and a row opens it", async (t) => {
  const blocked = { eligible: false, blockedBy: "approval" };
  const run = {
    topicId: topic.id,
    runId: "77777777-7777-4777-8777-000000000062",
    version: 9,
    format: "Both",
    status: "review",
    stages: [
      "brief",
      "post",
      "storyboard",
      "narration",
      "visuals",
      "render",
    ].map((stage) => ({
      stage,
      label: stage,
      state: "done",
      completed: 1,
      total: 1,
    })),
    reason: null,
    nextAction: null,
    usage: { completions: 6, remaining: 2 },
    candidates: { brief: null, post: null, video: null },
    citations: [],
    files: [],
    eligibility: { post: blocked, video: blocked, both: blocked },
    worker: null,
  };
  const data = world({
    current: run,
    row: progress({
      brief: null,
      hasSource: false,
      verified: false,
      Post: null,
      Video: null,
    }),
    research: { sources: [], claims: [] },
    history: [],
  });
  const { page, button, paths } = await open(t, data);
  for (const name of ["Post", "Storyboard", "Media", "Narration", "Preview"])
    await says(page, name, "In the draft run, not saved yet", "Draft ready");
  await says(page, "Research", "No sources yet", "Not started");
  await says(page, "Brief", "Not confirmed yet", "Not started");
  await button("Post").click();
  await page.waitForFunction(() => location.search.includes("section=studio"));
  await page.getByRole("region", { name: "Guided studio" }).waitFor();
  assert.ok(
    paths.every((p) => p.startsWith("GET ")),
    "opening a waiting draft prepares and sends nothing",
  );
});

test("empty stages wait for the draft run and own up when it is unread", async (t) => {
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const data = world({
    row: progress({ brief: null, Post: null, Video: null }),
    history: [],
    current: null,
    beforeCurrent: gate.promise,
  });
  const { page, button } = await open(t, data);
  await says(page, "Research", "3 sources, 2 verified claims", "Ready");
  await says(page, "Post", "Checking…", null);
  gate.resolve();
  await says(page, "Post", "Could not check", null);
  await says(page, "Brief", "Not confirmed yet", "Not started");
  // The run panel owns this read, so its own Recheck puts the rows right.
  data.current = undefined;
  await button("Recheck run").click();
  await says(page, "Post", "No post yet", "Not started");
});

test("changed inputs leave a finished cut out of date", async (t) => {
  const data = world();
  data.review = { ...data.review, canDecide: false, blockedBy: "inputs" };
  const { page } = await open(t, data);
  await says(page, "Preview", "Cut is out of date", "Needs attention");
});

test("a failed review never hides the finished cut or invents a decision", async (t) => {
  const { page } = await open(t, world({ review: null }));
  await says(page, "Media", "4 of 5 scenes have media", "In progress");
  await says(page, "Preview", "Could not check", null);
});

test("an approved cut that can no longer be exported asks for another look", async (t) => {
  const data = world();
  data.review = {
    ...data.review,
    decision: { status: "Approved" },
    canExport: true,
  };
  const { page } = await open(t, data);
  await says(page, "Preview", "Cut approved", "Approved");
  data.review = { ...data.review, canExport: false };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await says(page, "Preview", "Cut ready to watch", "Needs review");
});

test("returning to the window reads the stages again", async (t) => {
  const data = world();
  const { page } = await open(t, data);
  await says(page, "Research", "3 sources, 2 verified claims", "Ready");
  data.research = { sources: [{ id: "a" }], claims: [] };
  data.row = progress({ Post: output(4, "Approved") });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await says(page, "Research", "1 source, no verified claims", "In progress");
  await says(page, "Post", "Revision 4", "Approved");
});

test("an archived topic lists its stages without states or reads", async (t) => {
  const { page, paths } = await open(t, world(), { archived: true });
  await says(page, "Research", "Sources & verified claims", null);
  await says(page, "Preview", "Render, review & export", null);
  await page.waitForTimeout(300);
  assert.deepEqual(
    paths.filter((p) => /research|previews|narration|progress|outputs/.test(p)),
    [],
  );
});

test("a Post topic shows three stages and never reads video work", async (t) => {
  const only = post(62, "Three ways to free up disk space");
  const paths = [];
  const h = await studio(t, {
    active: [only],
    async intercept({ route, url }) {
      paths.push(url.pathname);
      if (url.pathname !== "/api/topic-progress") return false;
      await route.fulfill(
        ok([
          {
            id: only.id,
            hasSource: false,
            verified: false,
            brief: null,
            Post: null,
            Video: null,
          },
        ]),
      );
      return true;
    },
  });
  await h.waitForCollection([only.id]);
  await h.openTopic(only.id);
  await says(h.page, "Post", "No post yet", "Not started");
  assert.equal(await list(h.page).getByRole("listitem").count(), 3);
  assert.deepEqual(
    paths.filter((p) => p.includes("outputs")),
    [],
  );
});

for (const width of [320, 390, 1000, 1440])
  test("the stages fit at " + width + " px", async (t) => {
    const { page } = await open(t, world(), { width });
    await says(page, "Preview", "Cut ready to watch", "Needs review");
    const heights = await page
      .locator(".pipeline button")
      .evaluateAll((all) => all.map((el) => el.offsetHeight));
    assert.ok(heights.every((h) => h >= 44));
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  });
