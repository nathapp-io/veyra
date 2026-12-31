// Explicit offline integration test. Requires FFmpeg and a browser with H.264 playback.
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { createApp } from "../../api/dist/app-wiring.js";
import { StudioRunner } from "../../api/dist/modules/topics/studio-runner.js";
import { TOPIC_STORE } from "../../api/dist/modules/topics/topic-store.js";
import { reviewFixture } from "../../api/test/studio-review-cases.mjs";
import { render } from "../../api/dist/modules/social/video.js";
import { studio, studioBase } from "./brief-browser.mjs";
delete process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_SOCIAL_OWNER_KEY;
delete process.env.VEYRA_SOCIAL_LIVE;
test("AI review to campaign with FFmpeg, manual scheduling and approved export", async (t) => {
  const input = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x180:rate=12",
    "-t",
    "2",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "frag_keyframe+empty_moov",
    "-f",
    "mp4",
    "pipe:1",
  ]);
  for (const [ratio, width, height] of [
    ["9:16", 720, 1280],
    ["1:1", 1080, 1080],
    ["16:9", 1280, 720],
  ]) {
    const edit = {
      ratio,
      start: 0.25,
      end: 1.25,
      fit: ratio === "1:1" ? "cover" : "contain",
      cover: 0,
    };
    const video = await render(input, edit);
    const dimensions = execFileSync(
      "ffprobe",
      [
        "-count_packets",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height",
        "-of",
        "csv=p=0",
        "pipe:0",
      ],
      { input: video },
    )
      .toString()
      .trim();
    assert.equal(dimensions, width + "," + height);
    assert.deepEqual(await render(input, edit), video);
  }
  const app = await createApp();
  t.mock.method(app.get(StudioRunner), "onModuleInit", () => {});
  await app.init();
  t.after(() => app.close());
  const api = app.getHttpAdapter().getInstance();
  const store = app.get(TOPIC_STORE);
  const h = await reviewFixture(store);
  await h.save();
  await h.approve();
  await h.approveCut();
  assert.equal(
    (await store.progress()).find((row) => row.id === h.topic.id).Video
      .previewReady,
    true,
  );
  const original = store.exportCut.bind(store);
  store.exportCut = async (...args) => {
    const data = await original(...args);
    return Buffer.isBuffer(data) && args[3] === "video" ? input : data;
  };
  let version = 0;
  for (const change of [
    { op: "brand", name: "Garden" },
    ...["instagram", "facebook", "tiktok", "x"].map((network) => ({
      op: "account",
      brand: "Garden",
      name: "Test " + network,
      network,
      language: "English",
    })),
  ]) {
    const res = await api.inject({
      url: "/social",
      method: "POST",
      payload: { version: version++, change },
    });
    assert.equal(res.json().ret, 0);
  }
  const { page } = await studio(t, { width: 390, height: 860 });
  page.setDefaultTimeout(20000);
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url()).pathname
        .slice(4)
        .replace(/^\/topic-progress$/, "/topics/progress");
    assert.ok(
      [
        "/social",
        "/topics",
        "/topics/progress",
        "/social/video",
        "/social/media",
        "/topics/" + h.topic.id + "/studio/current",
      ].includes(url) ||
        (req.method() === "GET" &&
          url.startsWith("/topics/" + h.topic.id + "/")),
      "Unexpected " + req.method() + " " + url,
    );
    const res = await api.inject({
      url: url + new URL(req.url()).search,
      method: req.method(),
      ...(req.postData() ? { payload: req.postDataJSON() } : {}),
    });
    await route.fulfill({
      status: res.statusCode,
      contentType: res.headers["content-type"],
      body: res.rawPayload,
    });
  });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto(studioBase() + "/social");
  await click("Create AI video");
  await page.getByLabel("Production topic").selectOption(h.topic.id);
  await page.getByLabel("Title", { exact: true }).fill("Campaign title");
  await page.getByLabel("Campaign (optional)").fill("Mint week");
  await page.getByLabel("Starting copy").fill("The garden tour");
  for (const network of ["instagram", "facebook", "tiktok", "x"])
    await page.getByLabel(new RegExp("Test " + network + " · English")).check();
  await page
    .getByLabel("Copy for Test x")
    .fill("Synthetic account-specific tour");
  await click("Save video drafts");
  await page.locator(".video-project").first().waitFor();
  assert.equal(await page.locator(".video-project").count(), 4);
  assert.equal(
    await page.getByRole("button", { name: "Generate & review" }).count(),
    1,
  );
  await page.getByText(/Shared video · 4 destinations/).waitFor();
  await page
    .getByRole("button", {
      name: "Generate & review · " + h.topic.title,
      exact: true,
    })
    .waitFor();
  await page.goto(studioBase() + "/social?production=" + h.topic.id);
  await page.locator(".production-summary").waitFor();
  await click("Calendar");
  await click("Posts");
  const first = page.locator(".video-project").first();
  const enter = page
    .locator(".production-summary")
    .getByRole("button", { name: "Generate & review" });
  // A late response from a closed dialog must not unmount a reopened editor.
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  const finished = Promise.withResolvers();
  await page.route(
    "**/api/topics",
    async (route) => {
      held.resolve();
      await release.promise;
      await route.fulfill({ status: 503, body: "unavailable" }).catch(() => {});
      finished.resolve();
    },
    { times: 1 },
  );
  await enter.click();
  await held.promise;
  await click("Return to campaign");
  await enter.click();
  await page.getByRole("region", { name: "Guided studio" }).waitFor();
  await page.getByRole("button", { name: "Recheck progress" }).waitFor();
  const room = page.getByRole("dialog", { name: "Video production studio" });
  const assetId = "55555555-5555-4555-8555-555555555555";
  await page.route("**/revisions/*/media", (route) =>
    route.fulfill({
      json: {
        ret: 0,
        data: {
          revisionId: new URL(route.request().url()).pathname.split("/").at(-2),
          assets: [
            {
              id: assetId,
              name: "fixture.png",
              rights: "Synthetic",
              size: 8,
              mime: "image/png",
            },
          ],
          slots: {
            Hook: assetId,
            Setup: null,
            Change: null,
            Result: null,
            Takeaway: null,
            Audio: null,
          },
        },
      },
    }),
  );
  await page.route("**/revisions/*/motion", (route) =>
    route.request().method() === "POST"
      ? route.abort()
      : route.fulfill({
          json: {
            ret: 0,
            data: {
              revisionId: new URL(route.request().url()).pathname
                .split("/")
                .at(-2),
              jobs: [],
            },
          },
        }),
  );
  await room
    .getByRole("button", { name: "Media & motion", exact: true })
    .click();
  await room.locator('[data-role="outputs"][data-tool="media"]').waitFor();
  release.resolve();
  await finished.promise;
  const direction = room.locator('[data-role="motion-direction"]');
  await direction.fill("A quiet pan");
  const messages = [];
  page.once("dialog", async (d) => {
    messages.push(d.message());
    await d.dismiss();
  });
  await room.locator("nav").getByRole("button", { name: "Narration" }).click();
  assert.match(messages[0], /unsaved motion/);
  assert.equal(await direction.inputValue(), "A quiet pan");
  const beforeBack = page.url();
  page.once("dialog", (d) => d.dismiss());
  await page.goBack();
  await page.waitForURL(beforeBack);
  assert.equal(await direction.inputValue(), "A quiet pan");
  await room.locator('[data-role="motion-consent"]').check();
  await room.locator('[data-role="motion-queue"]').click();
  await room.locator('[data-role="motion-waiting"]').waitFor();
  page.once("dialog", async (d) => {
    messages.push(d.message());
    await d.dismiss();
  });
  await click("Return to campaign");
  assert.match(messages[1], /unconfirmed/);
  await room.locator('[data-role="motion-retry"]').waitFor();
  page.once("dialog", (d) => d.accept());
  await room
    .getByRole("button", { name: "Review cut", exact: true })
    .first()
    .click();
  await room.locator('[data-role="outputs"][data-tool="preview"]').waitFor();
  await click("Return to campaign");
  await first.getByText("Preview and approve this version").click();
  await first.getByLabel("Aspect ratio").selectOption("9:16");
  await first.getByLabel(/End ·/).fill("1");
  await click("Calendar");
  await click("Posts");
  await first.getByText("Preview and approve this version").click();
  assert.equal(await first.getByLabel("Aspect ratio").inputValue(), "9:16");
  assert.equal(await first.getByLabel(/End ·/).inputValue(), "1");
  await click("Load approved video");
  const video = first.locator("video");
  await video.waitFor();
  await video.evaluate(async (el) => {
    el.muted = true;
    await el.play();
  });
  await first.getByLabel("Allocated cost", { exact: false }).fill("1.25");
  page.once("dialog", (d) => d.accept());
  await click("Approve this version");
  await first.getByText(/Reviewed video/).waitFor();
  await first.getByText("Preview and approve this version").click();
  await click("Load approved video");
  await first.getByText("Download MP4").waitFor();
  await first.getByLabel(/Subtitle position/).selectOption("top");
  await click("Load approved video");
  await video.waitFor();
  assert.equal(await first.getByText("Download MP4").count(), 0);
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  const current = (await api.inject("/social")).json().data;
  const pinned = current.posts.find((p) => p.production.cut);
  assert.equal(pinned.production.cut.costSen, 125);
  assert.equal(pinned.production.cut.ratio, "9:16");
  assert.ok(
    current.posts.some((p) => p.text === "Synthetic account-specific tour"),
  );
  const { matchesVideo } =
    await import("../../api/dist/modules/social/video.js");
  assert.ok(await matchesVideo(store, h.topic.id, pinned.production.cut));
  assert.equal(
    await matchesVideo(store, h.topic.id, {
      ...pinned.production.cut,
      digest: "0".repeat(64),
    }),
    false,
  );
  for (const [index, ratio] of ["1:1", "16:9", "original"].entries()) {
    const card = page.locator(".video-project").nth(index + 1);
    await card.getByText("Preview and approve this version").click();
    await card.getByLabel("Aspect ratio").selectOption(ratio);
    await card.getByLabel(/Subtitle position/).selectOption("top");
    await card.getByRole("button", { name: "Load approved video" }).click();
    const el = card.locator("video");
    await el.waitFor();
    await el.evaluate(async (player) => {
      player.muted = true;
      await player.play();
    });
    page.once("dialog", (d) => d.accept());
    await card.getByRole("button", { name: "Approve this version" }).click();
    await card.getByText(/Reviewed video/).waitFor();
  }
  for (const network of ["instagram", "facebook", "tiktok", "x"])
    await page.getByLabel("Select Campaign title Test " + network).check();
  const schedule = page.getByRole("button", { name: "Schedule reminders" });
  assert.equal(await schedule.isDisabled(), true);
  await page.getByText(/Resolve pending edits/).waitFor();
  page.once("dialog", (d) => d.accept());
  await first.getByRole("button", { name: "Discard video changes" }).click();
  assert.equal(await schedule.isEnabled(), true);
  await click("Schedule reminders");
  await page
    .locator(".video-project")
    .first()
    .getByText("Preview saved video")
    .waitFor();
  const scheduled = (await api.inject("/social")).json().data.posts;
  assert.equal(scheduled.length, 4);
  assert.ok(scheduled.every((p) => p.state === "scheduled" && !p.dispatch));
  assert.equal(new Set(scheduled.map((p) => p.production.cut.ratio)).size, 4);
  await click("More tools");
  await click("Media");
  await page.getByLabel("Media topic").selectOption(h.topic.id);
  await click("Open linked videos");
  assert.equal(await page.locator(".video-project").count(), 4);
});
