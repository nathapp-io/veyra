import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { crc32 } from "node:zlib";
import { studio, both, ok, httpError, revisionView, revisionEntry, choice, id, snapshotId } from "./outputs-browser.mjs";

const topic = both(120, "Synthetic PNG and WebP comparison", "Simple");
const runId = id(121), jobId = id(122), token = id(123), claimId = id(124), otherClaim = id(125);
const standalone = "PNG preserves pixels without loss. WebP supports lossy compression.\n\nIn this synthetic example, the same image shrinks from 1000 KB to 600 KB: 40% less storage.";
const short = "Same synthetic image: 1000 KB PNG → 600 KB WebP. Compare quality before choosing.";
const quote = "The synthetic PNG is 1000 KB and the WebP is 600 KB.";
const citation = { id: "ref", excerptId: "local", claimId, title: "Synthetic comparison table", citation: "Operator fixture, row 1", quote };
const board = { style: "Simple", scenes: ["Hook", "Setup", "Change", "Result", "Takeaway"].map(line => ({seconds: 2, line, caption: "[0.00] " + line, note: "Original illustration"})) };
const candidate = { id: id(126), runId, version: 2, inputDigest: "a".repeat(64), dependencies: [], citations: [citation] };
const post = { ...candidate, shape: 2, output: "Post", blocks: [{kind: "plain", text: standalone.split("\n\n")[0]}, {kind: "factual", text: standalone.split("\n\n")[1], citations: ["ref"]}], short,
  shortBlocks: [{kind: "factual", text: short, citations: ["ref"]}] };
// Both shares the Post short copy, so its short-copy references stay Post-local.
const video = { ...candidate, id: id(127), shape: 2, output: "Video", storyboard: board, short,
  shortBlocks: [{kind: "factual", text: short, citations: ["ref"]}], shortCitationOwner: "Post",
  sceneCitations: [["ref"], ["ref"], ["ref"], ["ref"], ["ref"]] };
// A candidate persisted before assertion mappings existed keeps its copy unmapped.
const legacyPost = { ...candidate, shape: 1, output: "Post", blocks: post.blocks, short };
const legacyVideo = { ...candidate, id: id(129), shape: 1, output: "Video", storyboard: board, short };
// A Brief completion that reuses the same local citation id for a different quote.
const briefCitation = { ...citation, quote: "The synthetic brief excerpt is a different sentence." };
const brief = { ...candidate, id: id(128), shape: 2, output: "Brief", citations: [briefCitation],
  brief: { audience: "Synthetic readers", question: "Which format is smaller?", answer: briefCitation.quote, example: briefCitation.quote,
    evidence: [{kind: "factual", text: briefCitation.quote, citations: ["ref"]}] } };
const blocked = {eligible: false, blockedBy: "approval"}, eligible = {eligible: true, blockedBy: null};
const fileBase = `/api/topics/${topic.id}/studio/runs/${runId}/files/`;
const renderFile = name => ["video.mp4", "cover.png", "captions.vtt", "captions.srt"].includes(name);
/** A rendered artifact URL names the immutable render job that served it. */
const fileHref = (name, job = jobId) => fileBase + name + (renderFile(name) ? `?render=${job}` : "");
// Original silent navy color card, 108x192, 30 frames over two seconds.
// Generated with FFmpeg lavfi color, libx264 and filter_units=remove_types=6;
// embedded so browser tests need no FFmpeg installation or external media.
const mp4 = Buffer.from(`
AAAAJGZ0eXBpc29tAAACAGlzb21pc282aXNvMmF2YzFtcDQxAAAC721vb3YAAABsbXZoZAAAAAAAAAAAAAAAAAAAA+gAAAAAAAEA
AAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAIAAAHxdHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAA
AQAAAAAAAAAAAAAAAAAAQAAAAABsAAAAwAAAAAABjW1kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAPAAAAAAAVcQAAAAAAC1oZGxy
AAAAAAAAAAB2aWRlAAAAAAAAAAAAAAAAVmlkZW9IYW5kbGVyAAAAAThtaW5mAAAAFHZtaGQAAAABAAAAAAAAAAAAAAAkZGluZgAA
ABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAAD4c3RibAAAAKxzdHNkAAAAAAAAAAEAAACcYXZjMQAAAAAAAAABAAAAAAAAAAAA
AAAAAAAAAABsAMAASAAAAEgAAAAAAAAAARVMYXZjNjIuMjguMTAxIGxpYngyNjQAAAAAAAAAAAAAABj//wAAADZhdmNDAWQACv/h
ABlnZAAKrNlHGe/ARAAAAwAEAAADAHg8SJZYAQAGaOvjyyLA/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAQc3R0cwAAAAAAAAAAAAAA
EHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAChtdmV4AAAAIHRyZXgAAAAAAAAAAQAA
AAEAAAAAAAAAAAAAAAAAAABidWR0YQAAAFptZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAC1pbHN0
AAAAJal0b28AAAAdZGF0YQAAAAEAAAAATGF2ZjYyLjEyLjEwMQAAAWBtb29mAAAAEG1maGQAAAAAAAAAAQAAAUh0cmFmAAAAJHRm
aGQAAAA5AAAAAQAAAAAAAAMTAAAEAAAAADkBAQAAAAAAFHRmZHQBAAAAAAAAAAAAAAAAAAEIdHJ1bgAACgUAAAAeAAABaAIAAAAA
AAA5AAAIAAAAABAAABQAAAAADQAACAAAAAANAAAAAAAAAA0AAAQAAAAAFgAAFAAAAAAPAAAIAAAAAA0AAAAAAAAADQAABAAAAAAW
AAAUAAAAAA8AAAgAAAAADQAAAAAAAAANAAAEAAAAABYAABQAAAAADwAACAAAAAANAAAAAAAAAA0AAAQAAAAAFgAAFAAAAAAPAAAI
AAAAAA0AAAAAAAAADQAABAAAAAAWAAAUAAAAAA8AAAgAAAAADQAAAAAAAAANAAAEAAAAABYAABQAAAAADwAACAAAAAANAAAAAAAA
AA0AAAQAAAAAFQAACAAAAAIHbWRhdAAAADVliIQAEP/+5sD5llq4XOAHvosIutIuUl4pMMreD8p8Smr2v94fH5DZytpogHMAQIKx
JA9DzwAAAAxBmiRsQQ/+qlUAHLAAAAAJQZ5CeIb/AFBBAAAACQGeYXRC/wCDgAAAAAkBnmNqQv8Ag4EAAAASQZpoSahBaJlMCCH/
/qpVAByxAAAAC0GehkURLDf/AFBBAAAACQGepXRC/wCDgQAAAAkBnqdqQv8Ag4AAAAASQZqsSahBbJlMCCH//qpVABywAAAAC0Ge
ykUVLDf/AFBBAAAACQGe6XRC/wCDgAAAAAkBnutqQv8Ag4AAAAASQZrwSahBbJlMCH///qmWAG/BAAAAC0GfDkUVLDf/AFBBAAAA
CQGfLXRC/wCDgQAAAAkBny9qQv8Ag4AAAAASQZs0SahBbJlMCH///qmWAG/AAAAAC0GfUkUVLDf/AFBBAAAACQGfcXRC/wCDgAAA
AAkBn3NqQv8Ag4AAAAASQZt4SahBbJlMCH///qmWAG/BAAAAC0GflkUVLDf/AFBAAAAACQGftXRC/wCDgQAAAAkBn7dqQv8Ag4EA
AAASQZu8SahBbJlMCG///qeEAN2AAAAAC0Gf2kUVLDf/AFBBAAAACQGf+XRC/wCDgAAAAAkBn/tqQv8Ag4EAAAARQZv9SahBbJlM
CF///oywA2sAAABDbWZyYQAAACt0ZnJhAQAAAAAAAAEAAAAAAAAAAQAAAAAAAAgAAAAAAAAAAxMBAQEAAAAQbWZybwAAAAAAAABD
`, "base64");
let archive;
const cover = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
let files;
before(() => {
  files = new Map([["post.txt", Buffer.from(standalone)], ["short.txt", Buffer.from(short)], ["video.mp4", mp4], ["cover.png", cover], ["captions.vtt", Buffer.from("WEBVTT\n\n00:00.000 --> 00:01.000\nFixture\n")], ["captions.srt", Buffer.from("1\n00:00:00,000 --> 00:00:01,000\nFixture\n")], ["README.txt", Buffer.from("Private fixture. Video has burned captions; do not overlay captions again.\n")]]);
  archive = zip(files);
});
function fileLinks(job) {
  return ["video.mp4", "cover.png", "captions.vtt"].map(name => ({name, href: fileHref(name, job),
    mime: name.endsWith("mp4") ? "video/mp4" : name.endsWith("png") ? "image/png" : "text/vtt", bytes: files.get(name).length}));
}
function run(overrides = {}) {
  return {topicId: topic.id, runId, version: 9, format: "Both", status: "review", stages: [{stage: "render", label: "Render complete", state: "done", completed: 1, total: 1}], reason: null, nextAction: {kind: "save", label: "Review and save candidates"}, usage: {completions: 4, remaining: 4}, worker: null,
    candidates: {brief: null, post, video}, citations: [citation], renderJobId: jobId,
    files: fileLinks(jobId),
    eligibility: {post: blocked, video: blocked, both: blocked}, ...overrides};
}
function preparation(change = null) {
  return { token, expiresAt: new Date(Date.now()+600000).toISOString(), topic, provider: {provider: "synthetic", modelId: "fixture"}, preferences: {voice: "Puck", speed: 95}, prompts: [{number: 1, stage: "brief", template: "Synthetic comparison only"}], excerpts: [{id: "local", title: citation.title, citation: citation.citation, text: quote}], blockers: [], limits: {completions: 8, responseChars: 16000, consentSeconds: 3600}, disclosure: {inputs: ["topic", "source-excerpts", "intermediate-text", ...(change ? ["change-instructions"] : [])], changeScope: "named-outputs"}, change: change ? {change, affected: [{output: "Video", stages: ["narration", "alignment", "render"], reason: "Scene 3 (Change) only: take at 90%, dependent timing, render and package. Other takes and the Post stay unchanged."}]} : null };
}
const item = (overrides = {}) => ({claimId, citation: citation.citation, title: citation.title, quote, usedBy: ["Brief", "Post", "Video"], state: "open", newSource: false, inBrief: false, ...overrides});
function evidence(current, quotes = [item()], overrides = {}) {
  return {topicId: topic.id, runId, version: current.version, quotes, direction: "The main answer.", blocked: null, ...overrides};
}
async function setup(t, options = {}) {
  const selectedTopic = options.postOnly ? {...topic, format: "Post", style: undefined} : topic;
  const state = {current: options.start ? null : run(options.postOnly ? {format: "Post", candidates: {brief: null, post, video: null}, files: [], renderJobId: null}
    : options.brief ? {candidates: {brief, post, video}} : {}), saved: false, approved: false, cut: false, ...options};
  const views = {};
  for (const kind of options.postOnly ? ["Post"] : ["Post", "Video"]) views[`${topic.id}:${kind}`] = revisionView(topic.id, kind, {choices: [choice(120)], history: []});
  const h = await studio(t, {width: options.width ?? 1440, active: [selectedTopic], views, async intercept({route, url, request, fixture}) {
    const path = url.pathname;
    if (path.endsWith("/evidence")) {
      if (state.failEvidence) { await route.fulfill(httpError(503)); return true; }
      const listed = state.evidence ?? evidence(state.current, state.quotes);
      await route.fulfill(ok(state.saved ? {...listed, quotes: listed.quotes.map(q => ({...q, claimId: q.claimId ?? claimId, state: "verified", newSource: false, inBrief: true}))} : listed)); return true;
    }
    if (path.endsWith("/studio/current")) { await route.fulfill(state.current ? ok(state.current) : httpError(404)); return true; }
    if (path.endsWith("/studio/prepare")) { const body = request.postDataJSON(); const prepared = preparation(body.change); if (state.clarify) prepared.blockers.push({code: "clarification", message: "Name one scene and its pace"}); if (state.malformedChange && prepared.change) prepared.change.change = {text: {unsafe: true}, targets: ["arbitrary"]}; await route.fulfill(ok(prepared)); return true; }
    if (path.endsWith("/studio/runs")) { state.current = run({status: "queued", candidates: {brief: null, post: null, video: null}, files: []}); await route.fulfill(ok(state.current)); state.current = run(); return true; }
    if (path.endsWith("/actions")) {
      const body = request.postDataJSON();
      if (state.lostBody?.requestId === body.requestId) { await route.fulfill(ok(state.receipt)); return true; }
      if ((["revise", "edit"].includes(body.kind) && state.rejectChange) || (body.kind === "save" && state.staleSave)) { await route.fulfill(httpError(409)); return true; }
      if (body.kind === "edit" && state.loseEdit) { state.loseEdit = false; await route.fulfill(httpError(503)); return true; }
      if (body.kind === "save" && state.loseSave) { state.loseSave = false; await route.fulfill(httpError(503)); return true; }
      if (body.kind === "save") {
        state.saved = true;
        for (const out of body.outputs) fixture.setView(topic.id, out.output, revisionView(topic.id, out.output, {choices: [choice(120)], history: [revisionEntry({topicId: topic.id, kind: out.output, version: 1, briefVersion: 1, snapshot: 120, revision: out.output === "Post" ? 130 : 131, text: out.output === "Post" ? standalone : "VeyraStoryboard/1\n" + JSON.stringify(board)})]}));
      }
      if (body.kind === "edit") {
        const candidates = structuredClone(state.current.candidates);
        if (body.part === "paragraph") { candidates.post.blocks[body.index].text = body.text; candidates.post.id = id(140); }
        else if (body.part === "drawing") { candidates.video.sceneGraphics[body.index] = {...candidates.video.sceneGraphics[body.index], ...body.words}; candidates.video.id = id(141); }
        else { candidates.video.storyboard.scenes[body.index].line = body.text; candidates.video.id = id(141); }
        // Like the API, the receipt leaves out the word hints that a later read carries.
        const next = {...state.current, version: state.current.version + 1, candidates};
        state.current = {...next, words: {typos: [], unfamiliar: ["corrected"], repeats: []}};
        await route.fulfill(ok(next)); return true;
      }
      if (body.kind === "approve") {
        state.approved = true;
        for (const kind of body.selection === "Both" ? ["Post", "Video"] : [body.selection]) {
          const view = fixture.view(topic.id, kind);
          fixture.setView(topic.id, kind, {...view, history: view.history.map(h => ({...h, editorial: {status: "Approved"}}))});
        }
      }
      state.current = {...state.current, version: state.current.version + 1, eligibility: {post: state.approved ? eligible : blocked, video: state.cut ? eligible : blocked, both: state.approved && state.cut ? eligible : blocked}};
      if (state.secondRender && body.kind === "save") {
        // The same run now serves a newer render under a new bound URL.
        state.current = {...state.current, renderJobId: id(129), files: fileLinks(id(129))};
      }
      if (body.kind === "save" && state.loseCommittedSave) {
        state.loseCommittedSave = false; state.lostBody = body; state.receipt = structuredClone(state.current);
        state.current = {...state.current, version: state.current.version + 1};
        await route.fulfill(httpError(503)); return true;
      }
      await route.fulfill(ok(state.current)); return true;
    }
    if (path.endsWith("/review")) {
      if (request.method() === "POST") state.cut = true;
      await route.fulfill(ok({topicId: topic.id, revisionId: "88888888-8888-4888-8888-000000000131", jobId, decision: state.cut ? {status: "Approved"} : null, canDecide: state.approved && !state.cut, canExport: state.cut, blockedBy: state.approved ? null : "script"}));
      if (state.cut) state.current = {...state.current, eligibility: {post: eligible, video: eligible, both: eligible}};
      return true;
    }
    if (path.endsWith("/package")) {
      const selection = url.searchParams.get("selection");
      const bytes = selection === "Both" ? archive : zip(new Map([...files].filter(([name]) => selection === "Post" ? ["post.txt", "short.txt", "README.txt"].includes(name) : name !== "post.txt")));
      await route.fulfill(state.conflictDownload ? httpError(409) : {status: 200, contentType: "application/zip", headers: {"Content-Disposition": 'attachment; filename="veyra-reviewed.zip"'}, body: bytes}); return true;
    }
    if (path.startsWith(fileBase)) { const name = path.slice(fileBase.length); await route.fulfill({status: 200, contentType: name.endsWith("mp4") ? "video/mp4" : name.endsWith("png") ? "image/png" : "text/vtt", body: files.get(name)}); return true; }
    return false;
  }});
  await h.openTopic(topic.id);
  const review = h.page.getByRole("region", {name: "Private studio review"});
  if (!options.start && !options.skipReview) await review.waitFor();
  return {...h, review, state, action: kind => h.requests.filter(r => r.path.endsWith("/actions") && JSON.parse(r.body).kind === kind).map(r => JSON.parse(r.body))};
}
const changeField = h => h.review.getByRole("textbox", {name: "Change request"});
async function previewChange(h) {
  await changeField(h).fill("Slow down scene three");
  await h.review.getByLabel("Change target").selectOption("narration");
  await h.button("Preview change").click();
  await h.review.getByRole("region", {name: "Change consent"}).waitFor();
}
const tick = (h, text = quote) => h.review.getByRole("checkbox", {name: new RegExp("^I checked this at the source, .*: " + text.replaceAll(".", "\\.") + "$")});
async function record(h) { await h.button("Save checked drafts").click(); await h.button("Record and save").click(); }
async function save(h) {
  await tick(h).check();
  await record(h);
  await h.review.getByText("Saved Post revision 1", {exact: true}).waitFor();
}
async function approve(h) { await save(h); await h.button("Approve selected scripts").click(); await h.review.getByRole("status").filter({hasText: "Scripts approved"}).waitFor(); }

test("AC-1 healthy Both reaches artifact review after one start and zero intervening clicks", async t => {
  const h = await setup(t, {start: true});
  await h.button("Generate draft").click(); await h.button("Confirm create draft").click();
  await h.review.waitFor(); await h.review.getByText(short, {exact: true}).waitFor();
  assert.equal(h.requests.filter(r => r.path.endsWith("/studio/runs")).length, 1);
  assert.equal(h.action("resume").length + h.action("save").length + h.action("approve").length, 0);
});
test("AC-2 selected assertion reveals its exact cited excerpt and source", async t => {
  const h = await setup(t); await h.review.getByText("Assertions and sources", {exact: true}).click();
  await h.review.getByRole("button", {name: "Show citation ref"}).click();
  const source = h.review.getByRole("region", {name: "Citation ref"});
  assert.equal(await source.locator("blockquote").innerText(), quote);
  assert.match(await source.innerText(), /Operator fixture, row 1/);
});
test("AC-3 review displays exact standalone post and one shared short copy", async t => {
  const h = await setup(t);
  assert.equal(await h.review.getByLabel("Standalone post").innerText(), standalone);
  assert.equal(await h.review.getByText(short, {exact: true}).count(), 1);
});
test("AC-4 returned cover decodes and the returned video actually plays", async t => {
  const h = await setup(t); const image = h.review.getByRole("img", {name: "Candidate cover"});
  await image.evaluate(el => el.decode()); assert.ok(await image.evaluate(el => el.naturalWidth > 0));
  const player = h.review.getByLabel("Candidate video", {exact: true});
  assert.equal(await player.getAttribute("src"), fileHref("video.mp4"));
  await player.evaluate(async el => { el.muted = true; await el.play(); });
  await h.page.waitForFunction(() => document.querySelector('video[aria-label="Candidate video"]').currentTime > 0);
});
test("AC-5 burned candidate has no duplicate caption track or visual overlay", async t => {
  const h = await setup(t); const player = h.review.getByLabel("Candidate video", {exact: true}); await player.waitFor();
  assert.equal(await player.locator("track[default]").count(), 0);
  assert.equal(await player.evaluate(el => [...el.textTracks].filter(t => t.mode === "showing").length), 0);
  assert.equal(await h.review.locator('[data-role="caption-overlay"]').count(), 0);
  assert.match(await h.review.innerText(), /burned.*captions/i);
});
test("AC-6 change scope displays affected scene before any revise is sent", async t => {
  const h = await setup(t); await previewChange(h);
  const consent = await h.review.getByRole("region", {name: "Change consent"}).innerText();
  assert.match(consent, /Scene 3 \(Change\) only/);
  for (const input of [topic.title, "Puck", "95%", "named-outputs", "source-excerpts", "Synthetic comparison only"]) assert.ok(consent.includes(input), input);
  assert.equal(h.action("revise").length, 0);
  const sent = h.page.waitForResponse(r => r.url().endsWith("/actions"));
  await h.button("Confirm change").click(); await sent;
  assert.deepEqual(h.action("revise")[0].change, {text: "Slow down scene three", targets: ["narration"]});
});
test("AC-7 rejected change retains typed feedback", async t => {
  const h = await setup(t, {rejectChange: true}); await previewChange(h); await h.button("Confirm change").click();
  await h.review.getByRole("alert").waitFor(); assert.equal(await changeField(h).inputValue(), "Slow down scene three");
});
test("AC-8 save sends only the quotes the creator checked and reviewed candidate heads", async t => {
  const h = await setup(t); assert.equal(await h.review.locator('input[type="checkbox"]:checked').count(), 2, "only the two output selections start checked, never claims");
  await save(h); const body = h.action("save")[0];
  assert.deepEqual(body.quotes, [{claimId, citation: citation.citation, quote}]); assert.deepEqual(Object.keys(body).sort(), ["expectedVersion", "jobId", "kind", "outputs", "quotes", "requestId"]); assert.equal(body.expectedVersion, 9);
  assert.deepEqual(body.outputs, [{output: "Post", candidateVersion: 2, expectedHeadId: null}, {output: "Video", candidateVersion: 2, expectedHeadId: null}]);
  assert.equal(body.jobId, jobId);
});
test("AC-9 stale save retains current change editor text", async t => {
  const h = await setup(t, {staleSave: true}); await changeField(h).fill("Keep this unsent feedback");
  await tick(h).check(); await record(h);
  await h.review.getByRole("alert").waitFor(); assert.equal(await changeField(h).inputValue(), "Keep this unsent feedback");
  assert.equal(h.action("save").length, 1);
});
test("AC-10 script approval never selects or sends cut approval automatically", async t => {
  const h = await setup(t); await approve(h);
  assert.equal(h.action("approve")[0].jobId, null);
  assert.equal(h.requests.filter(r => r.path.endsWith("/review") && r.method === "POST").length, 0);
  const cut = h.review.getByLabel("I reviewed the cut separately"); assert.equal(await cut.isChecked(), false);
  await cut.check(); await h.button("Approve reviewed cut").click();
  await h.review.getByRole("status").filter({hasText: "Cut approved"}).waitFor();
  assert.equal(h.requests.filter(r => r.path.endsWith("/review") && r.method === "POST").length, 1);
});
test("AC-11 Post-only approval carries exactly selected Post ID and protocol fields", async t => {
  const h = await setup(t, {postOnly: true}); await approve(h); const body = h.action("approve")[0];
  assert.deepEqual(Object.keys(body).sort(), ["requestId", "expectedVersion", "kind", "selection", "postRevisionId"].sort());
  assert.match(body.requestId, /^[\da-f-]{36}$/); assert.equal(body.expectedVersion, 10); assert.equal(body.selection, "Post");
  assert.equal(body.postRevisionId, "88888888-8888-4888-8888-000000000130");
});
test("AC-12 a fresh download conflict locks export and displays a review action", async t => {
  const h = await setup(t, {postOnly: true, conflictDownload: true}); await approve(h); await h.button("Download approved ZIP").click();
  await h.review.getByRole("alert").filter({hasText: /changed/i}).waitFor();
  await h.button("Review current selection").waitFor(); assert.equal(await h.button("Download approved ZIP").isDisabled(), true);
});
test("AC-13 full Both journey downloads a real ZIP matching all approved bytes", async t => {
  const h = await setup(t); await approve(h); await h.review.getByLabel("I reviewed the cut separately").check(); await h.button("Approve reviewed cut").click();
  await h.review.getByRole("status").filter({hasText: "Cut approved"}).waitFor();
  await h.review.getByLabel("Download selection").selectOption("Both");
  const download = h.page.waitForEvent("download"); await h.button("Download approved ZIP").click();
  const result = await download; assert.equal(result.suggestedFilename(), "veyra-reviewed.zip");
  const actual = await readFile(await result.path()); assert.deepEqual(actual, archive);
  const entries = unzip(actual); assert.deepEqual([...entries.keys()].sort(), [...files.keys()].sort());
  for (const [name, bytes] of files) assert.deepEqual(entries.get(name), bytes, name);
  const query = new URLSearchParams(h.requests.find(r => r.path.includes("/package?")).path.split("?")[1]);
  assert.equal(query.get("selection"), "Both"); assert.equal(query.get("jobId"), jobId); assert.equal(query.get("expectedVersion"), "11");
});
test("AC-14 at 390px Tab reaches final approval controls without horizontal scrolling", async t => {
  const h = await setup(t, {width: 390}); await save(h);
  await h.review.getByLabel("Select Post output").focus();
  let reached = false;
  for (let i = 0; i < 70; i++) { await h.page.keyboard.press("Tab"); if (await h.button("Approve selected scripts").evaluate(el => el === document.activeElement)) { reached = true; break; } }
  assert.equal(reached, true); await h.page.keyboard.press("Enter");
  await h.review.getByRole("status").filter({hasText: "Scripts approved"}).waitFor();
  assert.equal(await h.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const cut = h.review.getByLabel("I reviewed the cut separately");
  await h.page.waitForFunction(() => [...document.querySelectorAll('input[type="checkbox"]')].some(el => el.parentElement.textContent.includes("I reviewed the cut separately") && !el.disabled));
  let reachedCut = false;
  for (let i = 0; i < 15; i++) { await h.page.keyboard.press("Tab"); if (await cut.evaluate(el => el === document.activeElement)) { reachedCut = true; break; } }
  assert.equal(reachedCut, true); await h.page.keyboard.press("Space"); await h.page.keyboard.press("Tab");
  assert.equal(await h.button("Approve reviewed cut").evaluate(el => el === document.activeElement), true);
  await h.page.keyboard.press("Enter"); await h.review.getByRole("status").filter({hasText: "Cut approved"}).waitFor();
});

test("uncertain save offers an identical explicit retry and unlocks only after confirmation", async t => {
  const h = await setup(t, {loseSave: true});
  await tick(h).check();
  await record(h); await h.review.getByRole("alert").waitFor();
  assert.equal(h.action("save").length, 1);
  await h.button("Retry identical action").click();
  await h.review.getByText("Saved Post revision 1", {exact: true}).waitFor();
  assert.deepEqual(h.action("save")[1], h.action("save")[0]);
  assert.equal(await h.button("Approve selected scripts").isEnabled(), true);
});
test("replaying a lost save receipt never rewinds a newer observed run version", async t => {
  const h = await setup(t, {loseCommittedSave: true});
  await tick(h).check(); await record(h);
  await h.review.getByRole("alert").waitFor(); await h.button("Review current selection").click();
  await h.review.getByText("Saved Post revision 1", {exact: true}).waitFor();
  await h.button("Retry identical action").click();
  await h.review.getByRole("status").filter({hasText: "Drafts saved"}).waitFor();
  await h.button("Approve selected scripts").click();
  await h.review.getByRole("status").filter({hasText: "Scripts approved"}).waitFor();
  assert.equal(h.action("approve")[0].expectedVersion, 11);
  assert.deepEqual(h.action("save")[1], h.action("save")[0]);
});
test("expired change preview never dispatches a revise action", async t => {
  const h = await setup(t); await previewChange(h);
  await h.page.evaluate(() => { const now = Date.now(); Date.now = () => now + 601000; });
  await h.button("Confirm change").click();
  assert.equal(h.action("revise").length, 0);
  await h.review.getByRole("alert").filter({hasText: /expired/i}).waitFor();
  assert.equal(await changeField(h).inputValue(), "Slow down scene three");
});
test("opening and cancelling recovery consent preserves unsent review feedback", async t => {
  const h = await setup(t, {current: run({status: "blocked", reason: "Consent expired"})});
  await changeField(h).fill("Keep my unsubmitted scene feedback");
  await h.button("Resume").click(); await h.page.getByRole("region", {name: "Run consent", exact: true}).waitFor();
  await h.button("Cancel preview").click();
  assert.equal(await changeField(h).inputValue(), "Keep my unsubmitted scene feedback");
});
test("malformed change preparation is rejected without crashing or sending", async t => {
  const h = await setup(t, {malformedChange: true});
  await changeField(h).fill("Slow down scene three"); await h.button("Preview change").click();
  await h.review.getByRole("alert").filter({hasText: /Invalid preparation/}).waitFor();
  assert.equal(await changeField(h).inputValue(), "Slow down scene three");
  assert.equal(h.action("revise").length, 0);
});

test("Both keeps an independent Post save, approval and download during media failure", async t => {
  const h = await setup(t, {current: run({status: "blocked", reason: "Visuals unavailable", candidates: {brief: null, post, video: null}, files: [], renderJobId: null})});
  assert.match(await h.review.getByRole("region", {name: "Video candidate"}).innerText(), /Visuals unavailable/);
  assert.equal(await h.review.getByLabel("Select Video output").isChecked(), false);
  await approve(h);
  assert.equal(h.action("save")[0].jobId, null); assert.deepEqual(h.action("save")[0].outputs.map(o => o.output), ["Post"]);
  assert.equal(h.action("approve")[0].selection, "Post");
  await h.review.getByLabel("Download selection").selectOption("Post");
  const downloaded = h.page.waitForEvent("download"); await h.button("Download approved ZIP").click();
  const entries = unzip(await readFile(await (await downloaded).path()));
  assert.deepEqual([...entries.keys()].sort(), ["README.txt", "post.txt", "short.txt"]);
  assert.equal(entries.get("post.txt").toString(), standalone);
  const query = new URLSearchParams(h.requests.find(r => r.path.includes("/package?")).path.split("?")[1]);
  assert.deepEqual([...query.keys()].sort(), ["selection", "expectedVersion", "postRevisionId"].sort());
});
test("ambiguous feedback requires clarification and unsaved feedback guards navigation", async t => {
  const h = await setup(t, {clarify: true});
  await changeField(h).fill("Make it better"); await h.button("Preview change").click();
  await h.review.getByText("Name one scene and its pace", {exact: true}).waitFor();
  assert.equal(await h.button("Confirm change").isDisabled(), true); assert.equal(h.action("revise").length, 0);
  let prompts = 0; h.page.on("dialog", async d => { prompts++; await d.dismiss(); });
  for (const [index, action] of ["Edit details", "Rename", "Archive topic"].entries()) {
    await h.button(action).click();
    assert.equal(prompts, index + 1, action);
    assert.equal(await changeField(h).inputValue(), "Make it better");
  }
});

for (const invalid of ["foreign media", "malformed candidate", "malformed drawing", "malformed eligibility"]) test(`invalid review data fails closed: ${invalid}`, async t => {
  const current = run();
  if (invalid === "foreign media") current.files = [{name: "video.mp4", href: "https://example.invalid/private.mp4", mime: "video/mp4", bytes: 10}];
  if (invalid === "malformed candidate") current.candidates = {...current.candidates, post: {...post, blocks: [null]}};
  if (invalid === "malformed drawing") current.candidates = {...current.candidates, video: {...video, sceneGraphics: [{layout: "grid", title: "x", subtitle: "", items: [null], highlight: null}, null, null, null, null]}};
  if (invalid === "malformed eligibility") current.eligibility = null;
  const h = await setup(t, {current, skipReview: true});
  await h.page.getByRole("region", {name: "Guided studio"}).getByRole("alert").filter({hasText: "Invalid run response"}).waitFor();
  assert.equal(await h.review.count(), 0);
  assert.equal(h.requests.filter(r => r.method === "POST").length, 0);
});

// Minimal standards-compliant stored ZIP fixture (CRC + directory), not a mocked download event.
function zip(entries) {
  const local = [], central = []; let offset = 0;
  for (const [name, bytes] of entries) {
    const n = Buffer.from(name), l = Buffer.alloc(30), c = Buffer.alloc(46), crc = crc32(bytes);
    l.writeUInt32LE(0x04034b50); l.writeUInt16LE(20, 4); l.writeUInt32LE(crc, 14); l.writeUInt32LE(bytes.length, 18); l.writeUInt32LE(bytes.length, 22); l.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(bytes.length, 20); c.writeUInt32LE(bytes.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    local.push(l, n, bytes); central.push(c, n); offset += l.length + n.length + bytes.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.size, 8); end.writeUInt16LE(entries.size, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
function unzip(bytes) {
  const entries = new Map(); let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const size = bytes.readUInt32LE(offset + 18), length = bytes.readUInt16LE(offset + 26), extra = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset + 30, offset + 30 + length).toString(); const start = offset + 30 + length + extra;
    const data = bytes.subarray(start, start + size); assert.equal(crc32(data), bytes.readUInt32LE(offset + 14));
    assert.equal(entries.has(name), false); entries.set(name, data); offset = start + size;
  }
  assert.equal(bytes.readUInt32LE(offset), 0x02014b50); return entries;
}

test("US-012 AC-2 a shared citation id resolves inside its own candidate completion", async t => {
  const h = await setup(t, {brief: true});
  const postSection = h.review.getByRole("region", {name: "Post candidate"});
  await postSection.getByText("Assertions and sources", {exact: true}).click();
  await postSection.getByRole("button", {name: "Show citation ref"}).first().click();
  const card = h.review.getByRole("region", {name: "Citation ref"});
  assert.equal(await card.locator("blockquote").innerText(), quote);
  assert.match(await card.innerText(), /Post candidate version 2/);
  const briefDetails = h.review.locator("details", {hasText: "Draft brief and assertions"});
  await h.review.getByText("Draft brief and assertions", {exact: true}).click();
  await briefDetails.getByRole("button", {name: "Show citation ref"}).first().click();
  const briefCard = h.review.getByRole("region", {name: "Citation ref"});
  assert.equal(await briefCard.locator("blockquote").innerText(), briefCitation.quote);
  assert.match(await briefCard.innerText(), /Brief candidate version 2/);
  assert.notEqual(await briefCard.locator("blockquote").innerText(), quote);
});

test("US-012 AC-2 the spoken scenes and shared short copy expose the exact evidence behind them", async t => {
  const h = await setup(t);
  const videoSection = h.review.getByRole("region", {name: "Video candidate"});
  await videoSection.getByText("Five scene script", {exact: true}).click();
  await videoSection.getByRole("button", {name: "Show citation ref"}).first().click();
  assert.equal(await h.review.getByRole("region", {name: "Citation ref"}).locator("blockquote").innerText(), quote);
  const shortSection = h.review.getByRole("region", {name: "Short copy"});
  await shortSection.getByText("Short copy assertions and sources", {exact: true}).click();
  assert.equal(await shortSection.getByText("Short copy assertion 1", {exact: true}).count(), 1);
  await shortSection.getByRole("button", {name: "Show citation ref"}).first().click();
  const card = h.review.getByRole("region", {name: "Citation ref"});
  assert.equal(await card.locator("blockquote").innerText(), quote);
  assert.match(await card.innerText(), /candidate version 2/);
});

test("US-012 AC-4 a newer render changes the media URL and remounts the element", async t => {
  const h = await setup(t, {secondRender: true});
  const player = h.review.getByLabel("Candidate video", {exact: true});
  assert.equal(await player.getAttribute("src"), fileHref("video.mp4"));
  await player.evaluate(el => { el.dataset.marker = "first-render"; });
  await save(h);
  const next = id(129);
  await h.page.waitForFunction(job => document.querySelector('video[aria-label="Candidate video"]').getAttribute("src").includes(job), next);
  const replaced = h.review.getByLabel("Candidate video", {exact: true});
  assert.equal(await replaced.getAttribute("src"), fileHref("video.mp4", next));
  assert.equal(await replaced.evaluate(el => el.dataset.marker ?? null), null, "the element is remounted for the new render");
});

test("US-006 AC-7 a run blocked for missing footage offers a freshly consented style change", async t => {
  const h = await setup(t, {current: run({status: "blocked", reason: "Documentary needs five approved clips with recorded rights",
    nextAction: {kind: "change-style", label: "Prepare a style change or add approved footage"}})});
  assert.match(await h.review.innerText(), /No qualifying approved footage was found/);
  assert.equal(await h.review.getByLabel("Change target").inputValue(), "visuals", "the offered recovery is preselected");
  await h.review.getByLabel("Change target").selectOption("visuals");
  await changeField(h).fill("Change the style to Simple");
  await h.button("Preview change").click();
  await h.review.getByRole("region", {name: "Change consent"}).waitFor();
  const sent = h.page.waitForResponse(r => r.url().endsWith("/actions"));
  await h.button("Confirm change").click(); await sent;
  assert.deepEqual(h.action("revise")[0].change, {text: "Change the style to Simple", targets: ["visuals"]});
});

test("Both keeps the shared short copy's references owned by the Post completion", async t => {
  // Disjoint citation ids: the Post and the Video completions share no local id.
  const postOwned = { ...post, citations: [{ ...citation, id: "postRef" }],
    blocks: [{ kind: "plain", text: standalone.split("\n\n")[0] }, { kind: "factual", text: standalone.split("\n\n")[1], citations: ["postRef"] }],
    shortBlocks: [{ kind: "factual", text: short, citations: ["postRef"] }] };
  const videoOwned = { ...video, citations: [{ ...citation, id: "videoRef" }],
    shortBlocks: [{ kind: "factual", text: short, citations: ["postRef"] }], shortCitationOwner: "Post",
    sceneCitations: [["videoRef"], ["videoRef"], ["videoRef"], ["videoRef"], ["videoRef"]] };
  const h = await setup(t, { current: run({ candidates: { brief: null, post: postOwned, video: videoOwned } }) });
  await h.review.getByText("Short copy assertions and sources", { exact: true }).click();
  await h.review.getByRole("button", { name: "Show citation postRef" }).first().click();
  assert.match(await h.review.getByRole("region", { name: "Citation postRef" }).innerText(), /Post candidate version 2/);
  await h.review.getByText("Five scene script", { exact: true }).click();
  await h.review.getByRole("button", { name: "Show citation videoRef" }).first().click();
  assert.match(await h.review.getByRole("region", { name: "Citation videoRef" }).innerText(), /Video candidate version 2/);
});

test("the script lists every word a scene drawing shows", async t => {
  const sceneGraphics = [{layout: "steps", title: "Two sizes", subtitle: "Same image", items: [{name: "PNG", text: "1000 KB"}, {name: "WebP", text: ""}], highlight: 1}, null, null, null, null];
  const h = await setup(t, { current: run({ candidates: { brief: null, post, video: {...video, sceneGraphics} } }) });
  await h.review.getByText("Five scene script", { exact: true }).click();
  const scenes = h.review.locator("details", { hasText: "Five scene script" });
  assert.equal(await scenes.getByText("On screen: Two sizes · Same image · PNG: 1000 KB · WebP", { exact: true }).count(), 1);
  assert.equal(await scenes.getByText(/^On screen/).count(), 1, "a plain title card lists nothing extra");
});

test("a candidate persisted before assertion mappings stays openable with an explicit recovery state", async t => {
  const h = await setup(t, { current: run({ candidates: { brief: null, post: legacyPost, video: legacyVideo } }) });
  assert.equal(await h.review.getByLabel("Standalone post").innerText(), standalone);
  assert.equal(await h.review.getByText(short, { exact: true }).count(), 1);
  assert.match(await h.review.innerText(), /saved before per-assertion citations were recorded/);
  assert.equal(await h.review.getByText("Short copy assertions and sources", { exact: true }).count(), 0, "no mapping is invented for the short copy");
  await h.review.getByText("Five scene script", { exact: true }).click();
  const scenes = h.review.locator("details", { hasText: "Five scene script" });
  assert.equal(await scenes.getByRole("button").count(), 0, "no scene citation is invented");
  assert.match(await scenes.innerText(), /Takeaway/);
  // The assertions that did record their own references still resolve.
  await h.review.getByText("Assertions and sources", { exact: true }).click();
  await h.review.getByRole("button", { name: "Show citation ref" }).first().click();
  assert.equal(await h.review.getByRole("region", { name: "Citation ref" }).locator("blockquote").innerText(), quote);
});

test("a paragraph is corrected in place with the creator's own words", async t => {
  const h = await setup(t);
  await h.review.getByText("Correct the wording", {exact: true}).click();
  await h.review.getByRole("button", {name: /^Correct paragraph 2/}).click();
  const field = h.review.getByRole("textbox", {name: "New text for paragraph 2"});
  assert.equal(await field.inputValue(), standalone.split("\n\n")[1]);
  assert.equal(await field.evaluate(node => node === document.activeElement), true);
  const saveButton = h.button("Save correction");
  assert.equal(await saveButton.isDisabled(), true, "nothing to save yet");
  await field.fill("  A  corrected paragraph. "); await saveButton.click();
  await h.review.getByRole("status").filter({hasText: "Correction saved"}).waitFor();
  assert.deepEqual(h.action("edit").map(({requestId, ...rest}) => rest), [{kind: "edit", expectedVersion: 9, candidateId: post.id, part: "paragraph", index: 1, text: "A corrected paragraph."}]);
  assert.match(await h.review.getByLabel("Standalone post").innerText(), /A corrected paragraph\./);
  assert.equal(await field.count(), 0);
  await h.page.waitForFunction(() => document.activeElement?.textContent?.startsWith("Correct paragraph 2"));
  await h.page.getByText("1 word not in the sources the AI read").waitFor();
});
test("correcting a scene says what is redone and what stays", async t => {
  const h = await setup(t);
  await h.review.getByText("Five scene script", {exact: true}).click();
  await h.review.getByRole("button", {name: "Correct scene 3", exact: true}).click();
  await h.review.getByText(/Only this scene is recorded again/).waitFor();
  await h.review.getByRole("textbox", {name: "New text for scene 3"}).fill("Said better.");
  await h.button("Save correction").click();
  await h.review.getByRole("status").filter({hasText: "Correction saved"}).waitFor();
  const [sent] = h.action("edit"); assert.deepEqual([sent.candidateId, sent.part, sent.index, sent.text], [video.id, "scene", 2, "Said better."]);
});
test("a refused correction keeps the typed words, and cancel drops them", async t => {
  const h = await setup(t, {rejectChange: true});
  await h.review.getByText("Correct the wording", {exact: true}).click();
  await h.review.getByRole("button", {name: /^Correct paragraph 1/}).click();
  const field = h.review.getByRole("textbox", {name: "New text for paragraph 1"});
  await field.fill("Kept words."); await h.button("Save correction").click();
  await h.review.getByRole("alert").waitFor();
  assert.equal(await field.inputValue(), "Kept words.");
  await h.button("Cancel correction").click(); assert.equal(await field.count(), 0);
});
test("newer text is never overwritten by an editor opened before it", async t => {
  const h = await setup(t);
  await h.review.getByText("Correct the wording", {exact: true}).click();
  await h.review.getByRole("button", {name: /^Correct paragraph 1/}).click();
  await h.review.getByRole("textbox", {name: "New text for paragraph 1"}).fill("My older idea.");
  const candidates = structuredClone(h.state.current.candidates); candidates.post.id = id(142); candidates.post.blocks[0].text = "Newer words.";
  h.state.current = {...h.state.current, version: 12, candidates};
  await h.button("Recheck progress").click();
  const kept = h.review.getByRole("region", {name: "Unsaved correction"}); await kept.waitFor();
  assert.equal(await kept.getByRole("textbox").inputValue(), "My older idea.");
  assert.equal(await h.button("Save correction").count(), 0);
  await h.button("Discard my words").click(); assert.equal(await kept.count(), 0);
  await h.review.getByRole("button", {name: /^Correct paragraph 1/}).click();
  assert.equal(await h.review.getByRole("textbox", {name: "New text for paragraph 1"}).inputValue(), "Newer words.");
});
test("words whose answer was lost are retried as sent", async t => {
  const h = await setup(t, {loseEdit: true});
  await h.review.getByText("Correct the wording", {exact: true}).click();
  await h.review.getByRole("button", {name: /^Correct paragraph 1/}).click();
  const field = h.review.getByRole("textbox", {name: "New text for paragraph 1"});
  await field.fill("Sent words."); await h.button("Save correction").click();
  await h.button("Retry identical action").waitFor();
  assert.equal(await field.isEditable(), false);
  await h.button("Retry identical action").click();
  await h.review.getByRole("status").filter({hasText: "Correction saved"}).waitFor();
  const [first, second] = h.action("edit"); assert.deepEqual(second, first);
});
test("a post waits for its script before it can be corrected, and keeps its line breaks", async t => {
  const waiting = await setup(t, {current: run({status: "blocked", candidates: {brief: null, post, video: null}, files: [], renderJobId: null})});
  assert.equal(await waiting.review.getByText("Correct the wording", {exact: true}).count(), 0);
  const broken = structuredClone(post); broken.blocks[0].text = "One line.\nAnother line.";
  const h = await setup(t, {postOnly: true, current: run({format: "Post", candidates: {brief: null, post: broken, video: null}, files: [], renderJobId: null})});
  await h.review.getByText("Correct the wording", {exact: true}).click();
  await h.review.getByRole("button", {name: /^Correct paragraph 1/}).click();
  assert.equal(await h.button("Save correction").isDisabled(), true);
  await h.review.getByRole("textbox", {name: "New text for paragraph 1"}).fill("One line.\nA better line.");
  await h.button("Save correction").click();
  await h.review.getByRole("status").filter({hasText: "Correction saved"}).waitFor();
  assert.equal(h.action("edit")[0].text, "One line.\nA better line.");
});
test("a stopped run offers no corrections", async t => {
  const h = await setup(t, {current: run({status: "stopped"})});
  assert.equal(await h.review.getByText("Correct the wording", {exact: true}).count(), 0);
});

const drawing = {layout: "grid", title: "PNG or WebP", subtitle: "", items: [{name: "PNG", text: "1000 KB"}, {name: "WebP", text: "600 KB"}], highlight: null};
const drawnRun = (overrides = {}) => run({candidates: {brief: null, post, video: {...video, sceneGraphics: [drawing, null, null, null, null]}}, footage: [3], ...overrides});
test("a drawing is corrected with all of its words in one form", async t => {
  const h = await setup(t, {current: drawnRun(), width: 390});
  await h.review.getByText("Five scene script", {exact: true}).click();
  assert.equal(await h.review.getByRole("button", {name: "Correct drawing 4"}).count(), 0, "scene 4 shows footage");
  await h.review.getByRole("button", {name: "Correct drawing 1"}).click();
  const form = h.review.getByRole("form", {name: "New words for drawing 1"}), field = name => form.getByRole("textbox", {name, exact: true});
  assert.equal(await field("Title").evaluate(node => node === document.activeElement), true);
  assert.equal(await h.button("Save correction").isDisabled(), true);
  assert.equal(await field("Title").getAttribute("maxlength"), "40");
  await field("Name 2").fill(""); assert.equal(await h.button("Save correction").isDisabled(), true, "a name is needed");
  await field("Name 2").fill("WebP"); await field("Text 2").fill(" 600  KB, lossy "); await field("Subtitle").fill("Same image");
  assert.equal(await h.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await h.button("Save correction").click();
  await h.review.getByRole("status").filter({hasText: "The drawing is being made again"}).waitFor();
  const [{requestId, ...sent}] = h.action("edit");
  assert.deepEqual(sent, {kind: "edit", expectedVersion: 9, candidateId: video.id, part: "drawing", index: 0,
    words: {title: "PNG or WebP", subtitle: "Same image", items: [{name: "PNG", text: "1000 KB"}, {name: "WebP", text: "600 KB, lossy"}]}});
  await h.review.getByText("On screen: PNG or WebP · Same image · PNG: 1000 KB · WebP: 600 KB, lossy").waitFor();
  await h.page.waitForFunction(() => document.activeElement?.textContent === "Correct drawing 1");
});
test("a scene without a drawing starts a title card, and stale words are kept to copy", async t => {
  const h = await setup(t, {current: drawnRun()});
  await h.review.getByText("Five scene script", {exact: true}).click();
  await h.review.getByRole("button", {name: "Correct drawing 2"}).click();
  await h.review.getByText(/This scene has no drawing/).waitFor();
  const form = h.review.getByRole("form", {name: "New words for drawing 2"});
  await form.getByRole("textbox", {name: "Title", exact: true}).fill("My title");
  h.state.current = drawnRun({version: 12, footage: [1, 3]});
  await h.button("Recheck progress").click();
  const kept = h.review.getByRole("region", {name: "Unsaved correction"}); await kept.waitFor();
  assert.equal(await kept.getByRole("textbox").inputValue(), "My title");
});

const page = "https://example.com/lab";
const several = () => [
  item({claimId: null, state: "new", newSource: true, citation: page, title: "Lab page", quote: "Used by all."}),
  item({claimId: null, state: "new", newSource: true, citation: page, title: "Lab page", quote: "Only the script.", usedBy: ["Video"]}),
  item({state: "verified", quote: "Known fact.", usedBy: ["Post"]}),
];
const panel = h => h.review.getByRole("region", {name: "Check the evidence"});
test("SPEC-030 quotes are listed by source and never ticked in advance", async t => {
  const h = await setup(t, {quotes: several()});
  await panel(h).getByText("Used by all.").waitFor();
  assert.deepEqual(await panel(h).getByRole("heading", {level: 4}).allInnerTexts(), ["Lab page", citation.title]);
  const link = panel(h).getByRole("link", {name: page}); assert.equal(await link.getAttribute("href"), page);
  assert.equal(await link.getAttribute("target"), "_blank"); assert.match(await link.getAttribute("rel"), /noopener/);
  assert.equal(await panel(h).locator("input:checked").count(), 0); assert.equal(await panel(h).locator("input").count(), 2);
  await panel(h).getByText("Already verified").waitFor(); await panel(h).getByText("Used by the brief, the Post and the script").waitFor();
  await panel(h).getByText("Post: 1 quote left to check.").waitFor(); await panel(h).getByText("Video: 2 quotes left to check.").waitFor();
  assert.equal(await h.button("Save checked drafts").isDisabled(), true);
  assert.equal(await panel(h).getByRole("button", {name: /all/i}).count(), 0);
});
test("SPEC-030 the confirmation names what is recorded before anything is sent", async t => {
  const h = await setup(t, {quotes: several()});
  await tick(h, "Used by all.").check();
  await panel(h).getByText("Video: 1 quote left to check.").waitFor(); assert.equal(await h.button("Save checked drafts").isDisabled(), true);
  await h.review.getByLabel("Select Video output").uncheck();
  await h.button("Save checked drafts").click();
  await h.page.waitForFunction(() => document.activeElement?.textContent === "What will be recorded");
  const asked = h.review.getByRole("region", {name: "What will be recorded"});
  assert.deepEqual(await asked.getByRole("listitem").allInnerTexts(), ["1 new source", "1 verified claim", "A new brief with the topic's verified claims. Direction: The main answer.", "The Post, as a draft to review"]);
  assert.equal(h.action("save").length, 0);
  await h.button("Cancel").click(); await asked.waitFor({state: "detached"});
  await h.page.waitForFunction(() => document.activeElement?.textContent === "Save checked drafts");
  await record(h); await h.review.getByText("Saved Post revision 1", {exact: true}).waitFor();
  assert.deepEqual(h.action("save").map(b => [b.quotes, b.outputs.map(o => o.output), b.jobId]), [[[{claimId: null, citation: page, quote: "Used by all."}], ["Post"], null]]);
});
test("SPEC-030 changing the choice closes an open confirmation", async t => {
  const h = await setup(t, {quotes: several()});
  await tick(h, "Used by all.").check(); await tick(h, "Only the script.").check(); await h.button("Save checked drafts").click();
  const asked = h.review.getByRole("region", {name: "What will be recorded"}); await asked.getByText("The script and its video, as a draft to review").waitFor();
  await tick(h, "Only the script.").uncheck(); await asked.waitFor({state: "detached"});
  assert.equal(h.action("save").length, 0);
});
test("SPEC-030 verified evidence and a current brief need no tick", async t => {
  const h = await setup(t, {evidence: evidence({version: 9}, [item({state: "verified", inBrief: true}), item({state: "verified", inBrief: false, quote: "Script.", usedBy: ["Video"]})])});
  await h.review.getByLabel("Select Video output").uncheck(); await h.button("Save checked drafts").click();
  assert.deepEqual(await h.review.getByRole("region", {name: "What will be recorded"}).getByRole("listitem").allInnerTexts(), ["The current brief is used as it is", "The Post, as a draft to review"]);
  await h.review.getByLabel("Select Video output").check(); await h.button("Save checked drafts").click();
  assert.match((await h.review.getByRole("region", {name: "What will be recorded"}).getByRole("listitem").allInnerTexts())[0], /^A new brief/, "the script needs a claim the brief lacks");
});
test("SPEC-030 a disputed or overlong quote says why it cannot be ticked", async t => {
  const h = await setup(t, {quotes: [item({state: "disputed"}), item({claimId: null, state: "long", quote: "Long quote.", usedBy: ["Video"]})]});
  await panel(h).getByText("The topic holds this as disputed.", {exact: false}).waitFor();
  assert.equal(await panel(h).getByRole("link", {name: "Open Research"}).getAttribute("href"), `/?topic=${topic.id}&section=research`);
  await panel(h).getByText("Too long to record as a claim.", {exact: false}).waitFor();
  assert.equal(await panel(h).locator("input").count(), 0); assert.equal(await h.button("Save checked drafts").isDisabled(), true);
  await panel(h).getByText("Post: 1 quote cannot be confirmed.").waitFor();
});
for (const [blocked, text] of [["topic", "The topic's title, format or style changed"], ["saved", "Another version was saved"], ["stopped", "This run was stopped"], ["writing", "The script is still being written"]])
  test(`SPEC-030 a run that cannot be saved says why: ${blocked}`, async t => {
    const h = await setup(t, {evidence: evidence({version: 9}, [item()], {blocked})});
    await panel(h).getByText(text, {exact: false}).waitFor();
    assert.equal(await panel(h).locator("input").count(), 0); assert.equal(await h.button("Save checked drafts").count(), 0);
  });
test("SPEC-030 ticks survive a refresh and a refused save, and guard leaving", async t => {
  const h = await setup(t, {quotes: several(), staleSave: true});
  await tick(h, "Used by all.").check(); await tick(h, "Only the script.").check();
  await record(h); await h.review.getByRole("alert").waitFor();
  h.state.quotes = several().slice(0, 1);
  await h.button("Review current selection").click();
  await panel(h).getByText("Only the script.").waitFor({state: "detached"});
  assert.equal(await tick(h, "Used by all.").isChecked(), true);
  const asked = []; h.page.on("dialog", async d => { asked.push(d.message()); await d.dismiss(); });
  await h.button("Rename").click(); assert.equal(asked.length, 1);
  await tick(h, "Used by all.").uncheck(); await h.button("Rename").click(); assert.equal(asked.length, 1);
});
for (const invalid of [{quotes: [item({state: "sure"})]}, {quotes: [item({usedBy: []})]}, {runId: id(1)}, {blocked: "no"}])
  test(`SPEC-030 invalid evidence fails closed: ${JSON.stringify(invalid).slice(0, 24)}`, async t => {
    const h = await setup(t, {evidence: {...evidence({version: 9}), ...invalid}});
    await h.review.getByRole("alert").waitFor(); assert.equal(await h.button("Save checked drafts").count(), 0);
  });
test("SPEC-030 an address that is no link is shown as text", async t => {
  const h = await setup(t, {quotes: [item({citation: "javascript:alert(1)"})]});
  await panel(h).getByText("javascript:alert(1)").waitFor(); assert.equal(await panel(h).getByRole("link").count(), 0);
});
for (const width of [320, 390, 1000, 1440])
  test(`SPEC-030 the evidence list fits at ${width} px`, async t => {
    const h = await setup(t, {width, quotes: [...several(), item({claimId: null, state: "new", citation: "https://example.com/" + "a".repeat(300), quote: "b".repeat(400)})]});
    await tick(h, "Used by all.").check();
    assert.equal(await h.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.SHOTS) await panel(h).screenshot({path: `${process.env.SHOTS}/evidence-${width}.png`});
  });
test("SPEC-030 a draft that is not written yet cannot be chosen for saving", async t => {
  const h = await setup(t, {current: run({candidates: {brief: null, post: null, video: null}, files: [], renderJobId: null})});
  await h.review.getByLabel("Select Post output").check(); await tick(h).check();
  await panel(h).getByText("Post: it can be saved once it is written.").waitFor();
  assert.equal(await h.button("Save checked drafts").isDisabled(), true);
});
test("SPEC-030 evidence that cannot be read says so and can be read again", async t => {
  const h = await setup(t, {failEvidence: true});
  await panel(h).getByText("What these drafts cite could not be read.").waitFor();
  h.state.failEvidence = false; await h.button("Review current selection").click(); await tick(h).waitFor();
});
test("SPEC-030 ticks that can no longer be used do not hold the creator on the page", async t => {
  const h = await setup(t, {quotes: several(), staleSave: true});
  await tick(h, "Used by all.").check(); await tick(h, "Only the script.").check(); await record(h); await h.review.getByRole("alert").waitFor();
  h.state.evidence = evidence({version: 9}, several(), {blocked: "saved"});
  await h.button("Review current selection").click(); await panel(h).getByText("Another version was saved", {exact: false}).waitFor();
  const asked = []; h.page.on("dialog", async d => { asked.push(d.message()); await d.dismiss(); });
  await h.button("Rename").click(); assert.equal(asked.length, 0);
});
test("SPEC-030 the same quote from two sources has two names", async t => {
  const h = await setup(t, {quotes: [item({claimId: null, state: "new", citation: page, title: "Lab page"}), item({claimId: null, state: "new", title: "Other page"})]});
  await panel(h).locator("li input").first().waitFor();
  assert.equal(new Set(await panel(h).locator("li input").evaluateAll(els => els.map(e => e.getAttribute("aria-label")))).size, 2);
});
test("SPEC-031 a run says when Veyra prepared it", async t => {
  const h = await setup(t, {current: run({automatic: {confirmedAt: "2026-01-05T00:00:00Z"}})});
  await h.page.getByText("Prepared by Veyra, as you agreed on Mon 5 Jan", {exact: false}).waitFor();
});
