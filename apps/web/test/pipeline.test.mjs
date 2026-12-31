import test from "node:test";
import assert from "node:assert/strict";
import { stages } from "../app/pipeline.ts";

const head = (changes = {}) => ({
  version: 1,
  status: "Draft",
  needsReview: false,
  ...changes,
});
const progress = (changes = {}) => ({
  id: "t",
  hasSource: true,
  verified: true,
  brief: 2,
  Post: null,
  Video: null,
  ...changes,
});
const job = (state, id = "j") => ({ id, state });
const production = ({ preview, ...changes } = {}) => ({
  preview: {
    visuals: Array(5).fill(null),
    visualMimes: Array(5).fill(null),
    audioId: null,
    selected: Array(5).fill(null),
    latest: null,
    lastReady: null,
    ...preview,
  },
  takes: 0,
  decision: null,
  ...changes,
});
const video = (changes = {}) => ({
  version: 1,
  scenes: { count: 5, seconds: 30 },
  style: "Color",
  production: production(),
  ...changes,
});
const row = (key, facts, format = "Both") => {
  const found = stages(format, { run: null, ...facts }).find(
    (s) => s.key === key,
  );
  return [found.detail, found.state];
};
const filled = (n, value) =>
  Array.from({ length: 5 }, (_, i) => (i < n ? value : null));

test("each format lists its own stages in order", () => {
  const keys = (format) => stages(format, {}).map((s) => s.key);
  assert.deepEqual(keys("Post"), ["research", "brief", "post"]);
  assert.deepEqual(keys("Video"), [
    "research",
    "brief",
    "video",
    "media",
    "narration",
    "preview",
  ]);
  assert.equal(keys("Both").length, 7);
});

test("research counts its sources and verified claims", () => {
  const research = (sources, verified) =>
    row("research", { research: { sources, verified } });
  assert.deepEqual(research(0, 0), ["No sources yet", "Not started"]);
  assert.deepEqual(research(1, 0), [
    "1 source, no verified claims",
    "In progress",
  ]);
  assert.deepEqual(research(3, 1), ["3 sources, 1 verified claim", "Ready"]);
  assert.deepEqual(research(3, 2), ["3 sources, 2 verified claims", "Ready"]);
});

test("shared progress stands in until the topic's own reads arrive", () => {
  const p = (changes) => row("research", { progress: progress(changes) });
  assert.deepEqual(p({ hasSource: false, verified: false }), [
    "No sources yet",
    "Not started",
  ]);
  assert.deepEqual(p({ verified: false }), ["Research started", "In progress"]);
  assert.deepEqual(p(), ["Verified evidence", "Ready"]);
  assert.deepEqual(row("research", {}), ["Could not check", null]);
  assert.deepEqual(row("brief", {}), ["Could not check", null]);
  for (const key of ["research", "brief", "post", "video"])
    assert.deepEqual(row(key, { loading: true }), ["Checking…", null]);
  assert.deepEqual(row("media", {}), ["Checking…", null]);
  assert.deepEqual(
    row("video", { progress: progress({ Video: head({ storyboard: true }) }) }),
    ["Revision 1", "Draft"],
  );
});

test("the brief is confirmed, missing or outdated", () => {
  const brief = (changes) => row("brief", { progress: progress(changes) });
  assert.deepEqual(brief(), ["Brief 2 confirmed", "Ready"]);
  assert.deepEqual(brief({ brief: null }), [
    "Not confirmed yet",
    "Not started",
  ]);
  assert.deepEqual(brief({ brief: null, Post: head({ needsReview: true }) }), [
    "Evidence changed",
    "Needs recheck",
  ]);
});

test("post and storyboard follow their editorial status", () => {
  for (const [status, state] of [
    ["Draft", "Draft"],
    ["In review", "Needs review"],
    ["Changes requested", "Changes requested"],
    ["Approved", "Approved"],
  ]) {
    const facts = {
      progress: progress({
        Post: head({ version: 3, status }),
        Video: head({ status }),
      }),
      video: video(),
    };
    assert.deepEqual(row("post", facts), ["Revision 3", state]);
    assert.deepEqual(row("video", facts), [
      "Revision 1, 5 scenes, 30 seconds",
      state,
    ]);
  }
  const none = {
    progress: progress(),
    video: video({ version: null, scenes: null, production: null }),
  };
  assert.deepEqual(row("post", none), ["No post yet", "Not started"]);
  assert.deepEqual(row("video", none), ["No storyboard yet", "Not started"]);
  assert.deepEqual(
    row("video", {
      progress: progress({ Video: head() }),
      video: video({ scenes: null, production: null }),
    }),
    ["Revision 1, plain text", "Draft"],
  );
});

test("production stages wait for a saved storyboard", () => {
  const facts = {
    progress: progress(),
    video: video({ version: null, scenes: null, production: null }),
  };
  for (const key of ["media", "narration", "preview"])
    assert.deepEqual(row(key, facts), [
      "Needs a saved storyboard",
      "Not started",
    ]);
});

test("a failed production read claims nothing", () => {
  const facts = { progress: progress({ Post: head() }), video: "failed" };
  for (const key of ["media", "narration", "preview"])
    assert.deepEqual(row(key, facts), ["Could not check", null]);
  assert.deepEqual(row("post", facts), ["Revision 1", "Draft"]);
});

test("media counts scenes, and only clips for Documentary", () => {
  const media = (n, changes = {}, mime = "image/png") =>
    row("media", {
      video: video({
        ...changes,
        production: production({
          preview: { visuals: filled(n, "a"), visualMimes: filled(n, mime) },
        }),
      }),
    });
  assert.deepEqual(media(0), ["0 of 5 scenes have media", "Not started"]);
  assert.deepEqual(media(4), ["4 of 5 scenes have media", "In progress"]);
  assert.deepEqual(media(5), ["5 of 5 scenes have media", "Ready"]);
  assert.deepEqual(media(5, { style: "Documentary" }), [
    "0 of 5 scenes have a clip",
    "Not started",
  ]);
  assert.deepEqual(media(5, { style: "Documentary" }, "video/mp4"), [
    "5 of 5 scenes have a clip",
    "Ready",
  ]);
  assert.deepEqual(media(0, { style: "Simple" }), [
    "0 of 5 scenes have media",
    "Optional",
  ]);
});

test("narration covers audio files, chosen takes and waiting takes", () => {
  const voice = (preview, takes = 0) =>
    row("narration", {
      video: video({ production: production({ preview, takes }) }),
    });
  assert.deepEqual(voice({ audioId: "a" }), ["Audio file chosen", "Ready"]);
  assert.deepEqual(voice({ selected: filled(5, "t") }), [
    "5 of 5 scenes have a voice",
    "Ready",
  ]);
  assert.deepEqual(voice({ selected: filled(3, "t") }), [
    "3 of 5 scenes have a voice",
    "In progress",
  ]);
  assert.deepEqual(voice({}, 1), ["1 take to listen to", "In progress"]);
  assert.deepEqual(voice({}, 2), ["2 takes to listen to", "In progress"]);
  assert.deepEqual(voice({}), ["No voice yet", "Not started"]);
});

test("preview follows the latest render, then the cut decision", () => {
  const cut = (preview, decision = null, facts = {}) =>
    row("preview", {
      video: video({ production: production({ preview, decision }) }),
      ...facts,
    });
  assert.deepEqual(cut({}), ["Waiting for media and narration", "Not started"]);
  assert.deepEqual(
    cut({
      visuals: filled(5, "a"),
      visualMimes: filled(5, "image/png"),
      audioId: "x",
    }),
    ["Ready to render", "Not started"],
  );
  const ready = { latest: job("ready"), lastReady: job("ready") };
  assert.deepEqual(cut(ready, "Pending"), [
    "Cut ready to watch",
    "Needs review",
  ]);
  assert.deepEqual(cut(ready, "Approved"), ["Cut approved", "Approved"]);
  assert.deepEqual(cut(ready, "Changes requested"), [
    "Changes requested on the cut",
    "Changes requested",
  ]);
  for (const state of ["queued", "running"])
    assert.deepEqual(
      cut({ latest: job(state, "new"), lastReady: job("ready") }, "Approved"),
      ["Rendering", "In progress"],
    );
  for (const state of ["failed", "interrupted"])
    assert.deepEqual(cut({ latest: job(state) }), [
      "Last render did not finish",
      "Needs attention",
    ]);
});

test("changed evidence never leaves a finished cut or draft looking approved", () => {
  const stale = head({ status: "Approved", needsReview: true });
  const facts = {
    progress: progress({ Post: stale, Video: stale }),
    video: video({
      production: production({
        preview: { latest: job("ready"), lastReady: job("ready") },
        decision: "Approved",
      }),
    }),
  };
  assert.equal(row("post", facts)[1], "Needs recheck");
  assert.equal(row("video", facts)[1], "Needs recheck");
  assert.deepEqual(row("preview", facts), [
    "Evidence changed",
    "Needs recheck",
  ]);
});

test("an unread voice list or cut review claims nothing", () => {
  const facts = (changes) => ({
    video: video({ production: production(changes) }),
  });
  assert.deepEqual(row("narration", facts({ takes: null })), [
    "Could not check",
    null,
  ]);
  assert.deepEqual(
    row("narration", facts({ takes: null, preview: { audioId: "a" } })),
    ["Audio file chosen", "Ready"],
  );
  assert.deepEqual(
    row(
      "preview",
      facts({ decision: "Unknown", preview: { lastReady: job("ready") } }),
    ),
    ["Could not check", null],
  );
});

test("a cut that no longer matches or failed to re-render says so", () => {
  const cut = (preview, changes = {}) =>
    row("preview", {
      video: video({ production: production({ preview, ...changes }) }),
    });
  const ready = { latest: job("ready"), lastReady: job("ready") };
  assert.deepEqual(cut(ready, { decision: "Outdated" }), [
    "Cut is out of date",
    "Needs attention",
  ]);
  for (const state of ["failed", "interrupted"])
    assert.deepEqual(
      cut(
        { latest: job(state, "new"), lastReady: job("ready") },
        { decision: "Approved" },
      ),
      ["Last render did not finish", "Needs attention"],
    );
});

test("a silent render is offered once the visuals are in place", () => {
  const facts = {
    video: video({
      production: production({
        preview: {
          visuals: filled(5, "a"),
          visualMimes: filled(5, "image/png"),
        },
      }),
    }),
  };
  assert.deepEqual(row("preview", facts), [
    "Ready to render, no voice yet",
    "Not started",
  ]);
});

test("a failed research read is not dressed up with a coarse fact", () => {
  assert.deepEqual(
    row("research", { progress: progress(), research: "failed" }),
    ["Could not check", null],
  );
});

/** A run as the server projects it. The status decides what a gap means. */
const runStages = (states, status) => ({
  status:
    status ??
    (states.includes("blocked")
      ? "blocked"
      : states.every((s) => s === "done")
        ? "review"
        : "running"),
  stages: [
    "evidence",
    "brief",
    "post",
    "storyboard",
    "narration",
    "visuals",
    "alignment",
    "render",
  ].map((stage, i) => ({ stage, state: states[i] })),
});
const all = (state) => runStages(Array(8).fill(state));
const empty = {
  progress: progress({ brief: null }),
  video: video({ version: null, scenes: null, production: null }),
};
const waiting = ["In the draft run, not saved yet", "Draft ready"];

test("a finished but unsaved run marks its stages as drafted", () => {
  const facts = { ...empty, run: all("done") };
  for (const key of ["post", "video", "media", "narration", "preview"]) {
    assert.deepEqual(row(key, facts), waiting);
    assert.equal(
      stages("Both", facts).find((s) => s.key === key).open,
      "studio",
    );
  }
  // Saving needs claims and a brief the creator confirmed, so a run never
  // speaks for either.
  assert.deepEqual(row("brief", facts), ["Not confirmed yet", "Not started"]);
  assert.deepEqual(
    row("research", { ...facts, research: { sources: 0, verified: 0 } }),
    ["No sources yet", "Not started"],
  );
});

test("saved work always wins over the run", () => {
  const saved = {
    progress: progress({ Post: head(), Video: head() }),
    video: video(),
    run: all("done"),
  };
  assert.deepEqual(row("post", saved), ["Revision 1", "Draft"]);
  assert.deepEqual(row("media", saved), [
    "0 of 5 scenes have media",
    "Not started",
  ]);
  assert.deepEqual(row("narration", saved), ["No voice yet", "Not started"]);
  assert.ok(stages("Both", saved).every((s) => s.open === undefined));
  // A saved Post leaves the unsaved video in the run.
  const half = {
    ...empty,
    progress: progress({ Post: head() }),
    run: all("done"),
  };
  assert.deepEqual(row("post", half), ["Revision 1", "Draft"]);
  assert.deepEqual(row("video", half), waiting);
});

test("a stopped run points at the first stage that needs attention", () => {
  const facts = {
    ...empty,
    run: runStages([
      "done",
      "done",
      "done",
      "blocked",
      "blocked",
      "blocked",
      "blocked",
      "blocked",
    ]),
  };
  assert.deepEqual(row("post", facts), waiting);
  assert.deepEqual(row("video", facts), [
    "The draft run stopped here",
    "Needs attention",
  ]);
  for (const key of ["media", "narration", "preview"])
    assert.equal(row(key, facts)[1], "Not started");
  // Aligning captions has no row of its own, so Preview carries it.
  const aligning = {
    ...empty,
    run: runStages([
      "done",
      "done",
      "done",
      "done",
      "done",
      "done",
      "blocked",
      "blocked",
    ]),
  };
  assert.deepEqual(row("preview", aligning), [
    "The draft run stopped here",
    "Needs attention",
  ]);
});

test("a run held up before any draft shows on the first output", () => {
  const at = (state) =>
    runStages([
      "done",
      state,
      ...Array(6).fill(state === "blocked" ? "blocked" : "pending"),
    ]);
  for (const [format, key] of [
    ["Both", "post"],
    ["Post", "post"],
    ["Video", "video"],
  ]) {
    assert.deepEqual(row(key, { ...empty, run: at("blocked") }, format), [
      "The draft run stopped here",
      "Needs attention",
    ]);
    assert.deepEqual(row(key, { ...empty, run: at("running") }, format), [
      "The draft run is on this now",
      "In progress",
    ]);
  }
  assert.equal(
    row("video", { ...empty, run: at("blocked") })[1],
    "Not started",
  );
});

test("a run at work shows where it is", () => {
  const facts = {
    ...empty,
    run: runStages([
      "done",
      "done",
      "running",
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
    ]),
  };
  assert.deepEqual(row("post", facts), [
    "The draft run is on this now",
    "In progress",
  ]);
  assert.equal(row("video", facts)[1], "Not started");
});

test("a run never hides changed evidence or an unread stage", () => {
  const stale = progress({ brief: null, Post: head({ needsReview: true }) });
  assert.deepEqual(
    row("brief", { ...empty, progress: stale, run: all("done") }),
    ["Evidence changed", "Needs recheck"],
  );
  assert.deepEqual(
    row("media", { progress: progress(), video: "failed", run: all("done") }),
    ["Could not check", null],
  );
});

test("until the run is read, an empty output is not called Not started", () => {
  for (const key of ["post", "video", "media", "narration", "preview"]) {
    assert.deepEqual(row(key, { ...empty, run: undefined }), [
      "Checking…",
      null,
    ]);
    assert.deepEqual(row(key, { ...empty, run: "failed" }), [
      "Could not check",
      null,
    ]);
    assert.equal(row(key, { ...empty, run: null })[1], "Not started");
  }
  // What is saved, and what only the creator can do, needs no run.
  for (const run of [undefined, "failed"]) {
    assert.equal(row("brief", { ...empty, run })[1], "Not started");
    assert.deepEqual(
      row("post", { ...empty, run, progress: progress({ Post: head() }) }),
      ["Revision 1", "Draft"],
    );
  }
});

test("a run the creator stopped is never still in progress", () => {
  // Stopping changes only the status. The step at work keeps saying running.
  for (const state of ["running", "pending"]) {
    const facts = {
      ...empty,
      run: runStages(
        ["done", "done", "done", state, ...Array(4).fill("pending")],
        "stopped",
      ),
    };
    assert.deepEqual(row("post", facts), waiting);
    assert.deepEqual(row("video", facts), [
      "The draft run stopped here",
      "Needs attention",
    ]);
    assert.equal(row("media", facts)[1], "Not started");
  }
});

test("a live run between two steps still shows where it is", () => {
  for (const status of ["queued", "running"]) {
    const facts = {
      ...empty,
      run: runStages(
        ["done", "done", "done", ...Array(5).fill("pending")],
        status,
      ),
    };
    assert.deepEqual(row("video", facts), [
      "The draft run is on this now",
      "In progress",
    ]);
    assert.equal(row("media", facts)[1], "Not started");
  }
});

test("a finished run that can no longer be saved is not called ready", () => {
  const facts = { ...empty, run: runStages(Array(8).fill("done"), "blocked") };
  for (const key of ["post", "video", "media", "narration", "preview"])
    assert.deepEqual(row(key, facts), [
      "Drafted, but the run needs a check first",
      "Needs attention",
    ]);
});
