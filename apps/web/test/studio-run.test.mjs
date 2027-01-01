import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
const next = fileURLToPath(new URL("../../../node_modules/next/dist/bin/next", import.meta.url));
const topic = { id: "66666666-6666-4666-8666-000000000011", title: "Synthetic space comparison", format: "Both", style: "Simple" };
const savedTopicId = "66666666-6666-4666-8666-000000000012";
const runId = "77777777-7777-4777-8777-000000000011";
const token = "88888888-8888-4888-8888-000000000011";
const pair = { provider: "synthetic", modelId: "fixture-model" };
const ineligible = { eligible: false, blockedBy: "approval" };
const evidenceBlocker = (label) => ({
  code: "evidence",
  message: "No evidence to write from. Add a source and record at least one claim from it.",
  nextAction: { kind: "clarify", label },
});
function run(overrides = {}) {
  return { topicId: topic.id, runId, version: 7, format: "Both", status: "running",
    stages: [{ stage: "narration", label: "Recording scene three", state: "running", completed: 2, total: 5 }],
    nextAction: null, reason: null, usage: { completions: 3, remaining: 5 },
    candidates: { brief: null, post: null, video: null }, citations: [], files: [],
    eligibility: { post: ineligible, video: ineligible, both: ineligible },
    worker: { online: true, lastHeartbeatAt: new Date().toISOString() }, ...overrides };
}
function prepare(input = topic, provider = pair) {
  const { id: _id, ...fields } = input;
  return { token, expiresAt: new Date(Date.now() + 600000).toISOString(), topic: fields, provider,
    prompts: [{ number: 1, stage: "brief", template: "Use only the disclosed synthetic excerpts. Intermediate text is sent in later stages." }],
    excerpts: [{ id: "fixture", title: "Local catalog", citation: "Synthetic measurement", text: "Before 1000 KB; after 600 KB." }],
    preferences: { voice: "Puck", speed: 95, ...(input.format === "Post" ? {} : { style: input.style }) },
    blockers: provider ? [] : [{ code: "setup-required", message: "Configure VEYRA_AI_PAIRS on the API host", nextAction: { kind: "set-up-ai", label: "Set up AI" } }],
    limits: { completions: 8, responseChars: 16000, previewSeconds: 600, consentSeconds: 3600, excerptCount: 8, excerptChars: 2000, boardCodePoints: 4000 },
    disclosure: { destination: provider, inputs: ["topic", "source-excerpts", "preferences", "intermediate-text"], completions: 8, responseChars: 16000, changeScope: "named-outputs" }, change: null };
}
let api, web, browser, project, base;
let state;
const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
before(async () => {
  api = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const path = req.url.split("?")[0];
    state.requests.push({ path, method: req.method, body });
    let data; let status = 200;
    if (path === "/topics" && req.method === "POST") {
      // A deferred save the scenario settles: the request arrived, the topic is
      // not saved yet.
      if (state.holdTopicPost) await state.holdTopicPost;
      if (state.failTopicPost) { state.failTopicPost = false; status = 503; data = null; }
      else { data = state.createdTopic = { id: savedTopicId, ...body }; state.topic = data; }
    }
    else if (path === "/topics") data = [state.topic];
    else if (path === "/social") data = state.social;
    else if (path === "/ai/options") data = { pairs: state.provider ? [pair] : [], prompt: "Reply with OK" };
    else if (path.endsWith("/studio/prepare")) {
      state.preparedTopic = body.topic ?? state.topic;
      data = prepare(state.preparedTopic, state.provider);
      if (state.evidence) data.blockers = [...data.blockers, evidenceBlocker(state.evidence)];
      if (body.preferences) data.preferences = { ...data.preferences, ...body.preferences };
      // A run-local recovery preview discloses the exact change text it would send.
      if (body.runId) data.change = { change: { text: "Recover against current inputs", targets: ["brief"] },
        affected: [{ output: "Video", stages: ["storyboard", "narration"], reason: "Current inputs changed; regenerate dependent outputs." }] };
      if (state.brand) data.brand = state.brand;
      if (state.turnedDown !== undefined) data.turnedDown = state.turnedDown;
      if (state.malformedPrepare) data.prompts = [null];
      if (state.malformedStyle) data.topic.style = { unsafe: true };
    }
    else if (path.endsWith("/studio/runs")) {
      if (path === "/studio/runs") state.topic = { ...state.preparedTopic, id: topic.id };
      data = state.current = run({ status: "queued", format: state.topic.format });
      if (state.failStart) { state.failStart = false; status = 503; }
    }
    else if (path.endsWith("/studio/current")) {
      data = state.current; if (!data) status = 404;
      if (state.failCurrent) { state.failCurrent = false; status = 503; }
    }
    else if (path.endsWith("/actions")) {
      if (body.kind === "resume" && !body.token && state.expired) status = 409;
      else if (state.failAction) { state.failAction = false; status = 503; }
      else data = state.current = run({ status: body.kind === "stop" ? "stopped" : "queued", version: body.expectedVersion + 1 });
    } else if (path.endsWith("/revisions")) data = { topicId: topic.id, kind: path.includes("/Post/") ? "Post" : "Video", history: [], choices: [] };
    else if (path.endsWith("/research")) data = { sources: [], claims: [] };
    else if (path.endsWith("/brief")) data = { verified: [], history: [] };
    else { status = 404; data = null; }
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ ret: status === 200 ? 0 : -status, data }));
  });
  state = { requests: [] };
  const port = await listen(api);
  project = mkdtempSync(join(root, ".next-studio-smoke-"));
  for (const entry of ["app", "proxy.ts", "next.config.mjs", "package.json", "tsconfig.json"]) cpSync(join(root, entry), join(project, entry), { recursive: true });
  const env = { ...process.env, VEYRA_TEST_API_PORT: String(port) };
  delete env.VEYRA_TEST_DIST_DIR;
  const build = spawnSync(process.execPath, [next, "build", "--webpack"], { cwd: project, env, encoding: "utf8" });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const probe = createServer(); const webPort = await listen(probe); await new Promise(resolve => probe.close(resolve));
  web = spawn(process.execPath, [next, "start", "--hostname", "127.0.0.1", "--port", String(webPort)], { cwd: project, env, stdio: "ignore" });
  base = `http://127.0.0.1:${webPort}`;
  for (let i = 0; i < 300; i++) {
    try { if ((await fetch(base)).ok) break; } catch { /* startup only */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  try { browser = await chromium.launch(); } catch (error) {
    if (!String(error.message).includes("Executable doesn't exist")) throw error;
    browser = await chromium.launch({ channel: "chrome" });
  }
}, { timeout: 290000 });
after(async () => {
  await browser?.close(); web?.kill();
  if (api) await new Promise(resolve => api.close(resolve));
  if (project) rmSync(project, { recursive: true, force: true });
});
async function setup(t, overrides = {}, open = true) {
  state = { topic: { ...topic }, provider: pair, current: null, requests: [], ...overrides };
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  t.after(() => context.close());
  const page = await context.newPage(); page.setDefaultTimeout(5000);
  // Registered before the first navigation so a test can await the mount load
  // instead of racing it against the first rendered text.
  const currentResponse = page.waitForResponse(r => r.url().endsWith("/studio/current"), { timeout: 30000 }).catch(() => null);
  await page.goto(base + (open ? `/?topic=${topic.id}` : ""));
  await page.getByRole(open ? "heading" : "button", { name: open ? topic.title : "New topic", exact: true }).waitFor();
  return { page, button: name => page.getByRole("button", { name, exact: true }), requests: state.requests, currentResponse };
}
const region = page => page.getByRole("region", { name: "Guided studio" });

test("AC-1 opening a topic restores observations with zero model requests", async t => {
  const { page, requests, currentResponse } = await setup(t);
  await currentResponse;
  await page.getByText("Workspace").waitFor();
  // The Overview hides the guided run panel when no run exists (US-005).
  assert.equal(await region(page).count(), 0);
  assert.ok(requests.some(r => r.path.endsWith("/studio/current")));
  assert.deepEqual(requests.filter(r => r.method !== "GET"), []);
});
test("AC-2 provider blocker offers one Set up AI and a host-only recheck", async t => {
  const { page, button, requests } = await setup(t, { provider: null });
  await button("Generate draft").click();
  await button("Set up AI").waitFor();
  assert.equal(await button("Set up AI").count(), 1);
  await button("Set up AI").click();
  await page.getByText(/On the API host, configure VEYRA_AI_PAIRS/).waitFor();
  assert.equal(await region(page).locator('input[type="password"]').count(), 0);
  state.provider = pair;
  await button("Recheck AI").click();
  await button("Confirm create draft").waitFor();
  assert.equal(requests.filter(r => r.path.endsWith("/studio/runs")).length, 0);
});
test("AC-3 Create draft discloses the actual destination and all allowed inputs", async t => {
  const { page, button, requests } = await setup(t);
  await button("Generate draft").click();
  const consent = page.getByRole("region", { name: "Run consent" });
  await consent.waitFor();
  const text = await consent.innerText();
  for (const value of ["synthetic", "fixture-model", topic.title, "source-excerpts", "intermediate-text", "Puck", "95", "8", "16000", "named-outputs", "Synthetic measurement", "Before 1000 KB", "Use only the disclosed"]) assert.ok(text.includes(value), value);
  assert.equal(requests.filter(r => r.path.endsWith("/studio/runs")).length, 0);
});
test("AC-4 confirmed new form starts once even on same-tick double activation", async t => {
  const { page, button, requests } = await setup(t, {}, false);
  await button("New topic").click();
  await page.getByLabel("Title", { exact: true }).fill("Synthetic new topic");
  await button("Generate draft").click();
  await button("Confirm create draft").evaluate(el => { el.click(); el.click(); });
  await region(page).getByText("queued", { exact: true }).waitFor();
  const starts = requests.filter(r => r.path === "/studio/runs");
  assert.equal(starts.length, 1); assert.equal(starts[0].body.consent, true);
  assert.equal(starts[0].body.token, token); assert.match(starts[0].body.requestId, /^[\da-f-]{36}$/);
  assert.equal(requests.filter(r => r.path === "/topics" && r.method === "POST").length, 0);
  assert.equal(new URL(page.url()).searchParams.get("topic"), topic.id);
});
test("AC-5 existing Create draft uses the scoped real rewrite", async t => {
  const { page, button, requests } = await setup(t);
  await button("Generate draft").click(); await button("Confirm create draft").click();
  await region(page).getByText("queued", { exact: true }).waitFor();
  assert.equal(requests.filter(r => r.path === `/topics/${topic.id}/studio/runs`).length, 1);
  assert.equal(requests.filter(r => r.path === "/studio/runs").length, 0);
});
test("AC-6 current response distinguishes waiting from recording scene three", async t => {
  const { page } = await setup(t, { current: run({ status: "blocked", reason: "Waiting for local worker", stages: [{stage: "narration", label: "Waiting for local worker", state: "blocked", reason: "Waiting for local worker", completed: 0, total: 5}], worker: { online: false, lastHeartbeatAt: null } }) });
  await region(page).getByText("Waiting for local worker", { exact: true }).first().waitFor();
  state.current = run();
  await region(page).getByRole("status").filter({ hasText: "Recording scene three" }).waitFor();
  assert.match(await region(page).innerText(), /2 \/ 5/);
});
test("AC-7 reload restores the same active run without another start", async t => {
  const { page, requests } = await setup(t, { current: run() });
  await region(page).getByText(runId, { exact: false }).waitFor();
  await page.reload();
  await region(page).getByRole("status").filter({ hasText: "Recording scene three" }).waitFor();
  assert.equal(requests.filter(r => r.method === "POST").length, 0);
  assert.ok(requests.filter(r => r.path.endsWith("/studio/current")).length >= 2);
});
test("AC-8 keyboard stop carries the observed expectedVersion", async t => {
  const { page, button, requests } = await setup(t, { current: run() });
  await button("Stop").focus(); await page.keyboard.press("Enter");
  await region(page).getByText("stopped", { exact: true }).waitFor();
  const actions = requests.filter(r => r.path.endsWith(`/${runId}/actions`));
  assert.equal(actions.length, 1); assert.equal(actions[0].body.expectedVersion, 7); assert.equal(actions[0].body.kind, "stop");
});
test("AC-9 expired resume opens a fresh consent preview instead of starting", async t => {
  const { page, button, requests } = await setup(t, { current: run({ status: "stopped", reason: "Consent expired" }), expired: true });
  await button("Resume").click();
  await page.getByRole("region", { name: "Run consent" }).waitFor();
  const preview = requests.find(r => r.path.endsWith("/studio/prepare"));
  assert.equal(preview.body.runId, runId);
  assert.equal(requests.filter(r => r.path.endsWith("/studio/runs")).length, 0);
  await button("Confirm resume").click();
  await region(page).getByText("queued", { exact: true }).waitFor();
  const resumed = requests.find(r => r.body?.kind === "resume" && r.body.token);
  assert.equal(resumed.body.expectedVersion, 7); assert.equal(resumed.body.token, token);
});
test("resume consent shows the exact change text and targets before confirming", async t => {
  const { page, button, requests } = await setup(t, { current: run({ status: "blocked", reason: "Current inputs changed" }) });
  await button("Resume").click();
  const consent = page.getByRole("region", { name: "Run consent" });
  await consent.waitFor();
  const change = consent.getByRole("region", { name: "Change being sent" });
  const text = await change.innerText();
  assert.ok(text.includes("Recover against current inputs"), text);
  assert.ok(text.includes("Change targets: brief"), text);
  assert.ok(text.includes("Current inputs changed; regenerate dependent outputs."), text);
  assert.ok(text.includes("storyboard, narration"), text);
  assert.equal(requests.filter(r => r.body?.kind === "resume").length, 0, "disclosure precedes confirmation");
});
const candidateId = "99999999-9999-4999-8999-000000000011";
const waiting = (extra = {}, fields = {}) => run({ status: "blocked", reason: "Check the example before the copy is written", nextAction: { kind: "approve-example", label: "Check the example" },
  usage: { completions: 2, remaining: 6 }, example: { candidateId, text: "Zipping holiday photos", answer: "Usually no.", wantedAnswer: null, subject: "holiday photos", comparedOn: null, unfamiliar: ["holiday", "photos"],
    sources: [{ title: "Synthetic zip notes", citation: "Fixture 1", quote: "Zipping a text file saves space." }], ...extra }, ...fields });
test("the drafted example is shown with its quotes and words no source contains", async t => {
  const { page, button, requests } = await setup(t, { current: waiting() });
  const check = page.getByRole("region", { name: "Check the example" });
  const text = await check.innerText();
  for (const value of ["About: holiday photos", "Zipping holiday photos", "Not in the sources the AI read: holiday, photos.", "Synthetic zip notes", "Fixture 1", "Zipping a text file saves space.", "Nothing has been written or recorded yet"]) assert.ok(text.includes(value), value);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Is this right?");
  assert.equal(await button("Resume").count(), 0, "accepting is the only way on"); assert.equal(await button("Stop").count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await button("Looks right, continue").evaluate(el => { el.click(); el.click(); });
  await region(page).getByText("queued", { exact: true }).waitFor();
  assert.equal(await check.count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("role")), "status", "focus follows the decision");
  const actions = requests.filter(r => r.path.endsWith(`/${runId}/actions`));
  assert.equal(actions.length, 1);
  const { requestId, ...body } = actions[0].body; assert.match(requestId, /^[\da-f-]{36}$/);
  assert.deepEqual(body, { kind: "example", decision: "use", candidateId, expectedVersion: 7 });
});
test("asking for another example states its cost and needs room for the writing", async t => {
  const { page, button, requests } = await setup(t, { current: waiting({ unfamiliar: [], sources: [] }) });
  await page.getByText("Asking again uses one more completion. An example you replace stays out of the post and the video.").waitFor();
  assert.equal(await page.getByText(/Not in the sources/).count(), 0);
  await page.getByText(/names no source/).waitFor();
  await button("Ask for another example").click();
  await region(page).getByText("queued", { exact: true }).waitFor();
  assert.equal(requests.find(r => r.body?.kind === "example").body.decision, "another");
  const low = await setup(t, { current: waiting({}, { usage: { completions: 6, remaining: 2 } }) });
  assert.equal(await low.button("Ask for another example").isDisabled(), true);
  assert.equal(await low.button("Looks right, continue").isEnabled(), true);
  const post = await setup(t, { topic: { ...topic, format: "Post", style: undefined }, current: waiting({ comparedOn: "a synthetic parcel" }, { format: "Post", worker: null, usage: { completions: 6, remaining: 2 } }) });
  await post.page.getByText("Everything is compared on: a synthetic parcel").waitFor();
  assert.equal(await post.button("Ask for another example").isEnabled(), true, "one output needs one completion less");
});
test("a lost example decision is retried as the identical submission", async t => {
  const { page, button, requests } = await setup(t, { current: waiting(), failAction: true });
  await button("Looks right, continue").click();
  await region(page).getByRole("alert").waitFor();
  await button("Looks right, continue").click();
  await region(page).getByText("queued", { exact: true }).waitFor();
  const [first, second] = requests.filter(r => r.body?.kind === "example").map(r => r.body);
  assert.deepEqual(second, first);
});
test("the finished copy lists likely typos first and folds the other words away", async t => {
  const words = { typos: [{ word: "zig", meant: "zip" }], unfamiliar: ["colorful", "ladder"], repeats: ["adds a tiny bit of overhead every single time"], answer: "Zip once, usually." };
  const post = { id: candidateId, runId, version: 1, inputDigest: "d", dependencies: [], citations: [], shape: 2, output: "Post", blocks: [{ kind: "plain", text: "Zig saves space." }], short: "Zig.", shortBlocks: [{ kind: "plain", text: "Zig." }] };
  const { page } = await setup(t, { current: run({ words, candidates: { brief: null, post, video: null } }) });
  const check = page.getByRole("region", { name: "Words to check" });
  await check.getByText("did it mean “zip”?").waitFor();
  await check.getByText("Zip once, usually.").waitFor(); await check.getByText("The answer you approved").waitFor();
  await check.getByText("“adds a tiny bit of overhead every single time”").waitFor();
  assert.equal(await check.getByText("colorful, ladder").isVisible(), false);
  await check.getByText("2 words not in the sources the AI read").click();
  assert.equal(await check.getByText("colorful, ladder").isVisible(), true);
  for (const [bad, count] of [[{ typos: [], unfamiliar: [] }, 0], [{ typos: ["zig"], unfamiliar: [] }, 0]]) {
    const other = await setup(t, { current: run({ words: bad, candidates: { brief: null, post, video: null } }) });
    if (typeof bad.typos[0] === "string") await region(other.page).getByRole("alert").filter({ hasText: "Invalid run response" }).waitFor();
    else await region(other.page).getByText("Zig saves space.").waitFor();
    assert.equal(await other.page.getByRole("region", { name: "Words to check" }).count(), count);
  }
});
test("an example from an API that does not name its subject still opens", async t => {
  const { page, button } = await setup(t, { current: waiting({ subject: undefined }) });
  await button("Looks right, continue").waitFor();
  assert.equal(await page.getByText(/^About:/).count(), 0);
});
test("the creator can type the example they want", async t => {
  const { page, button, requests } = await setup(t, { current: waiting() });
  const field = page.getByLabel("Or name the example you want");
  assert.equal(await button("Ask for this one").isDisabled(), true);
  await page.getByText(/These words are sent to the AI\. You will see/).waitFor();
  await field.fill("   "); assert.equal(await button("Ask for this one").isDisabled(), true);
  await field.fill("  a   Word document "); await field.press("Enter");
  await region(page).getByText("queued", { exact: true }).waitFor();
  const { requestId, ...body } = requests.find(r => r.body?.kind === "example").body; assert.ok(requestId);
  assert.deepEqual(body, { kind: "example", decision: "wish", wish: "a Word document", candidateId, expectedVersion: 7 });
  const asked = await setup(t, { current: waiting({ wanted: "a Word document" }) });
  await asked.page.getByText("You asked for: a Word document").waitFor();
  const low = await setup(t, { current: waiting({}, { usage: { completions: 6, remaining: 2 } }) });
  assert.equal(await low.page.getByLabel("Or name the example you want").isDisabled(), true);
});
test("the answer is shown first and the creator can say what it should be", async t => {
  const { page, button, requests } = await setup(t, { current: waiting({ wantedAnswer: "Say why", corrections: ["It is advice"] }) });
  const text = await page.getByRole("region", { name: "Check the example" }).innerText();
  assert.ok(text.indexOf("Usually no.") > 0 && text.indexOf("Usually no.") < text.indexOf("Zipping holiday photos"), text);
  assert.ok(text.includes("You asked it to say: Say why") && text.includes("You asked to fix: It is advice"));
  const field = page.getByLabel("Or say what the answer should be");
  assert.equal(await button("Write it again").isDisabled(), true);
  await field.fill(" Say which is  safer,\nand why ");
  const box = await field.boundingBox(); assert.ok(box.width > 240 && box.height >= 80, "a long sentence stays readable on a phone");
  await page.getByLabel("What is true instead (it will not be mentioned)").fill("16 is advice");
  await button("Write it again").click();
  await region(page).getByText("queued", { exact: true }).waitFor();
  const { requestId, ...body } = requests.find(r => r.body?.kind === "example").body; assert.ok(requestId);
  assert.deepEqual(body, { kind: "example", decision: "answer", answer: "Say which is safer, and why", fix: "16 is advice", candidateId, expectedVersion: 7 });
  const old = await setup(t, { current: waiting({ answer: undefined, wantedAnswer: undefined }) });
  await old.button("Looks right, continue").waitFor();
  assert.equal(await old.page.getByText("The answer it will give").count(), 0);
  assert.equal(await old.button("Write it again").count(), 0, "an API that sends no answer cannot rewrite one");
});
test("an incomplete example fails closed", async t => {
  const { page, button } = await setup(t, { current: waiting({ sources: [{ title: "Only a title" }] }) });
  await region(page).getByRole("alert").filter({ hasText: "Invalid run response" }).waitFor();
  assert.equal(await button("Looks right, continue").count(), 0);
});
test("AC-10 Post mode never shows the worker checklist", async t => {
  const { page, button } = await setup(t, { topic: { ...topic, format: "Post", style: undefined }, current: run({ format: "Post", worker: null }) });
  await region(page).waitFor();
  await button("Stop").waitFor();
  assert.equal(await page.getByRole("region", { name: "Local worker" }).count(), 0);
  assert.equal(await region(page).getByText(/Voice, aligner, graphics/).count(), 0);
});
test("AC-11 unsaved editor blocks guided navigation away from the draft", async t => {
  const { page, button, requests } = await setup(t);
  await button("Post").click();
  const draft = page.getByRole("textbox", { name: "Draft", exact: true });
  await draft.fill("Keep my synthetic unsaved text");
  let prompts = 0; page.on("dialog", async d => { prompts++; await d.dismiss(); });
  await button("Overview").click();
  assert.equal(prompts, 1); assert.equal(await draft.inputValue(), "Keep my synthetic unsaved text");
  assert.equal(requests.filter(r => r.path.endsWith("/studio/prepare")).length, 0);
});
test("AC-12 phone 390px keeps Create draft visible without horizontal scrolling", async t => {
  const { page, button } = await setup(t);
  await button("Generate draft").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await button("Generate draft").click();
  await page.getByRole("region", { name: "Run consent" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});
test("AC-13 real Next never rewrites studio-jobs claim to the worker service", async t => {
  const { requests } = await setup(t, {}, false);
  const res = await fetch(base + "/api/studio-jobs/claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(res.status, 404);
  assert.equal(requests.filter(r => r.path.includes("studio-jobs")).length, 0);
});
test("AC-14 active live region announces the new server stage after polling", async t => {
  const { page, requests } = await setup(t, { current: run() });
  const live = region(page).getByRole("status");
  await live.filter({ hasText: "Recording scene three" }).waitFor();
  state.current = run({ version: 8, stages: [{ stage: "render", label: "Rendering final cut", state: "running", completed: 0, total: 1 }], nextAction: { kind: "recheck", label: "Wait for the render" } });
  await live.filter({ hasText: "Rendering final cut" }).waitFor();
  assert.match(await live.innerText(), /Wait for the render/);
  assert.ok(requests.filter(r => r.path.endsWith("/studio/current")).length >= 2);
});
test("AC-15 a heartbeat older than 45s shows offline and its exact last heartbeat", async t => {
  const heartbeat = new Date(Date.now() - 46000).toISOString();
  const { page } = await setup(t, { current: run({ worker: { online: true, lastHeartbeatAt: heartbeat } }) });
  const worker = page.getByRole("region", { name: "Local worker" });
  await worker.getByText(/Offline/).waitFor();
  assert.match(await worker.innerText(), /Waiting for local worker/);
  assert.equal(await worker.locator("time").getAttribute("datetime"), heartbeat);
});

test("lost start response retries the identical submission without claiming running", async t => {
  const { page, button, requests } = await setup(t, { failStart: true });
  await button("Generate draft").click(); await button("Confirm create draft").click();
  await region(page).getByRole("alert").waitFor();
  assert.equal(await region(page).getByRole("status").count(), 0);
  await button("Confirm create draft").click();
  await region(page).getByText("queued", { exact: true }).waitFor();
  const starts = requests.filter(r => r.path.endsWith("/studio/runs"));
  assert.equal(starts.length, 2); assert.deepEqual(starts[0].body, starts[1].body);
});
test("malformed preparation stays in an actionable error instead of crashing", async t => {
  const { page, button, requests } = await setup(t, { malformedPrepare: true });
  await button("Generate draft").click();
  await region(page).getByRole("alert").filter({ hasText: "Invalid preparation" }).waitFor();
  assert.equal(await button("Confirm create draft").count(), 0);
  assert.equal(requests.filter(r => r.path.endsWith("/studio/runs")).length, 0);
});
test("the preview names examples turned down before, and refuses an unusable list", async (t) => {
  const { page, button } = await setup(t, { turnedDown: ["a browser <b>tab</b>", "a photo"] }); await button("Generate draft").click();
  await region(page).getByText("Examples you turned down before. They are sent, so that this draft leaves them out: a browser <b>tab</b>; a photo").waitFor();
  const broken = await setup(t, { turnedDown: "tab" }); await broken.button("Generate draft").click(); await region(broken.page).getByRole("alert").filter({ hasText: "Invalid preparation" }).waitFor();
});
test("a malformed optional style never reaches the consent renderer", async t => {
  const { page, button } = await setup(t, { malformedStyle: true });
  await button("Generate draft").click();
  await region(page).getByRole("alert").filter({hasText: "Invalid preparation"}).waitFor();
  assert.equal(await button("Confirm create draft").count(), 0);
});
test("uncertain new-topic confirmation offers an identical retry, not a new preparation", async t => {
  const { page, button, requests } = await setup(t, { failStart: true }, false);
  await button("New topic").click();
  await page.getByLabel("Title", {exact: true}).fill("Synthetic uncertain topic");
  await button("Generate draft").click(); await button("Confirm create draft").click();
  await button("Retry confirmation").click();
  await region(page).getByText("queued", {exact: true}).waitFor();
  const starts = requests.filter(r => r.path === "/studio/runs");
  assert.equal(starts.length, 2); assert.deepEqual(starts[0].body, starts[1].body);
  assert.equal(requests.filter(r => r.path === "/studio/prepare").length, 1);
});
test("keyboard stop transfers focus to Resume", async t => {
  const { page, button } = await setup(t, { current: run() });
  await button("Stop").focus(); await page.keyboard.press("Enter");
  await button("Resume").waitFor();
  assert.equal(await button("Resume").evaluate(el => el === document.activeElement), true);
});
test("transient polling failure keeps observing the authoritative run", async t => {
  const { page } = await setup(t, { current: run() });
  await region(page).getByRole("status").filter({ hasText: "Recording scene three" }).waitFor();
  state.failCurrent = true;
  await region(page).getByRole("alert").waitFor();
  state.current = run({ stages: [{stage: "render", label: "Recovered render", state: "running", completed: 0, total: 1}] });
  await region(page).getByRole("status").filter({ hasText: "Recovered render" }).waitFor();
});
test("editing a local preference requires a fresh preview and stores no consent", async t => {
  const { page, button, requests } = await setup(t);
  await button("Generate draft").click();
  await page.getByLabel("Local voice preference").selectOption("River");
  await button("Update preview").click();
  await page.getByRole("region", {name: "Run consent"}).getByText("Voice: River · Speed: 95%").waitFor();
  assert.equal(requests.filter(r => r.path.endsWith("/studio/prepare")).at(-1).body.preferences.voice, "River");
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("veyra.studio.preferences.v1"))), {voice: "River", speed: 95});
  assert.equal(requests.filter(r => r.path.endsWith("/studio/runs")).length, 0);
});

// --- US-002: evidence step in the preview ---------------------------------

const evidenceMessage = "No evidence to write from. Add a source and record at least one claim from it.";

async function newTopicPreview(t, overrides = {}, fields = {}) {
  const { page, button, requests } = await setup(t, { evidence: "Add a source", ...overrides }, false);
  await button("New topic").click();
  await page.getByLabel("Title", { exact: true }).fill(fields.title ?? "Synthetic evidence topic");
  await page.getByRole("radio", { name: fields.format ?? "Video", exact: true }).check();
  if ((fields.format ?? "Video") !== "Post") await page.getByLabel("Video style").selectOption(fields.style ?? "Documentary");
  await button("Generate draft").click();
  const consent = page.getByRole("region", { name: "Run consent" });
  await consent.waitFor();
  return { page, button, requests, consent };
}

test("AC-1 a saved topic's evidence blocker shows the next action button", async t => {
  const { page, button } = await setup(t, { evidence: "Record a claim" });
  await button("Generate draft").click();
  const consent = page.getByRole("region", { name: "Run consent" });
  await consent.getByText(evidenceMessage, { exact: true }).waitFor();
  assert.equal(await consent.getByRole("button", { name: "Record a claim", exact: true }).count(), 1);
});

test("AC-2 Confirm create draft is disabled by an evidence blocker", async t => {
  const { page, button } = await setup(t, { evidence: "Record a claim" });
  await button("Generate draft").click();
  const consent = page.getByRole("region", { name: "Run consent" });
  await consent.getByRole("button", { name: "Confirm create draft", exact: true }).waitFor();
  assert.equal(await consent.getByRole("button", { name: "Confirm create draft", exact: true }).isDisabled(), true);
});

test("AC-3 Record a claim opens the topic at section=research", async t => {
  const { page, button, requests } = await setup(t, { evidence: "Record a claim" });
  await button("Generate draft").click();
  const consent = page.getByRole("region", { name: "Run consent" });
  await consent.getByRole("button", { name: "Record a claim", exact: true }).click();
  await page.getByRole("region", { name: "Topic research" }).waitFor();
  const params = new URL(page.url()).searchParams;
  assert.equal(params.get("topic"), topic.id);
  assert.equal(params.get("section"), "research");
  assert.ok(requests.some(r => r.method === "GET" && r.path === `/topics/${topic.id}/research`));
});

test("AC-4 an unsaved topic's evidence preview offers Save topic and add a source", async t => {
  const { consent } = await newTopicPreview(t);
  assert.equal(await consent.getByRole("button", { name: "Save topic and add a source", exact: true }).count(), 1);
  assert.equal(await consent.getByRole("button", { name: "Add a source", exact: true }).count(), 0);
});

test("AC-5 Save topic and add a source saves once on same-tick double activation", async t => {
  const { page, button, requests } = await newTopicPreview(t);
  await button("Save topic and add a source").evaluate(el => { el.click(); el.click(); });
  await page.getByRole("region", { name: "Topic research" }).waitFor();
  const creates = requests.filter(r => r.method === "POST" && r.path === "/topics");
  assert.equal(creates.length, 1);
});

test("AC-6 the saved topic body holds the preview title, format and style", async t => {
  const { page, button, requests, consent } = await newTopicPreview(
    t,
    { evidence: "Add a source" },
    { title: "Synthetic evidence topic", format: "Video", style: "Documentary" },
  );
  await consent.getByText("Topic: Synthetic evidence topic · Video Documentary", { exact: true }).waitFor();
  await button("Save topic and add a source").click();
  await page.getByRole("region", { name: "Topic research" }).waitFor();
  const created = requests.find(r => r.method === "POST" && r.path === "/topics");
  assert.deepEqual(created.body, { title: "Synthetic evidence topic", format: "Video", style: "Documentary" });
});

test("AC-7 after saving the preview shows Research for the returned topic id", async t => {
  const { page, button, requests } = await newTopicPreview(t);
  await button("Save topic and add a source").click();
  await page.getByRole("region", { name: "Topic research" }).waitFor();
  const params = new URL(page.url()).searchParams;
  assert.equal(params.get("topic"), savedTopicId);
  assert.equal(params.get("section"), "research");
  await page.getByRole("heading", { name: "Synthetic evidence topic", exact: true }).waitFor();
  assert.ok(requests.some(r => r.method === "GET" && r.path === `/topics/${savedTopicId}/research`));
});

test("AC-8 saving the unsaved preview sends no studio run request", async t => {
  const { page, button, requests } = await newTopicPreview(t);
  await button("Save topic and add a source").click();
  await page.getByRole("region", { name: "Topic research" }).waitFor();
  assert.equal(requests.filter(r => r.path === "/studio/runs" || r.path.endsWith("/studio/runs")).length, 0);
});

test("AC-9 a 503 saving the preview shows the save error inside it", async t => {
  const { page, consent } = await newTopicPreview(t, { failTopicPost: true });
  await consent.getByRole("button", { name: "Save topic and add a source", exact: true }).click();
  await consent.getByText("Could not save this topic. Check the API and try again.", { exact: true }).waitFor();
  assert.equal(await consent.isVisible(), true);
  assert.equal(await page.locator("dialog[open]").count(), 1);
});

test("AC-10 after a 503 activating save again sends a second POST", async t => {
  const { page, button, requests, consent } = await newTopicPreview(t, { failTopicPost: true });
  await button("Save topic and add a source").click();
  await consent.getByText("Could not save this topic. Check the API and try again.", { exact: true }).waitFor();
  await button("Save topic and add a source").click();
  await page.getByRole("region", { name: "Topic research" }).waitFor();
  assert.equal(requests.filter(r => r.method === "POST" && r.path === "/topics").length, 2);
});

test("B1 a late preview save never closes the replacement New topic draft", async t => {
  const hold = Promise.withResolvers();
  const { page, button, requests } = await newTopicPreview(t, { holdTopicPost: hold.promise });
  const answered = page.waitForResponse(response =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/api/topics");
  await button("Save topic and add a source").click();
  // The API has the create request, and has not answered it yet.
  for (let i = 0; i < 200 && !requests.some(r => r.method === "POST" && r.path === "/topics"); i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const creates = () => requests.filter(r => r.method === "POST" && r.path === "/topics");
  assert.equal(creates().length, 1, "the preview save reached the API");
  // A save in flight does not hold the dialog open, so Escape dismisses it.
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelectorAll("dialog[open]").length === 0);
  // A replacement draft opens in the same dialog before that save answers.
  await button("New topic").click();
  const replacement = page.getByLabel("Title", { exact: true });
  await replacement.fill("Synthetic replacement topic");
  hold.resolve();
  await answered;
  // The saved topic joins the library, and the late answer of the abandoned
  // dialog stops there: the replacement draft stays open and untouched.
  await page.locator(`article.card[data-topic-id="${savedTopicId}"]`).waitFor({ state: "attached" });
  assert.equal(await page.locator("dialog[open]").count(), 1);
  assert.equal(await replacement.inputValue(), "Synthetic replacement topic");
  assert.equal(new URL(page.url()).search, "");
  assert.equal(creates().length, 1);
});

test("AC-11 Social Studio evidence button opens Research in a new tab", async t => {
  const accountId = "66666666-6666-4666-8666-0000000000a1";
  const social = {
    version: 1,
    brands: ["Synthetic"],
    accounts: [{ id: accountId, brand: "Synthetic", network: "instagram", name: "main", language: "English", paused: false }],
    posts: [{
      id: "66666666-6666-4666-8666-0000000000b1", account: accountId, text: "Synthetic social copy",
      at: new Date(Date.now() + 3600000).toISOString(), plan: "", title: topic.title, state: "draft",
      production: { topic: topic.id }, metrics: [], history: [],
    }],
    inbox: [], durable: false, stale: [], productionTitles: { [topic.id]: topic.title },
  };
  state = { topic: { ...topic }, provider: pair, current: null, requests: [], evidence: "Record a claim", social };
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(base + "/social?production=" + topic.id);
  await page.getByRole("button", { name: "Generate & review · " + topic.title, exact: true }).click();
  const room = page.getByRole("dialog", { name: "Video production studio" });
  await room.waitFor();
  await room.getByRole("button", { name: "Preview draft request", exact: true }).click();
  const consent = room.getByRole("region", { name: "Run consent" });
  await consent.waitFor();
  const opened = context.waitForEvent("page");
  await consent.getByRole("button", { name: "Record a claim", exact: true }).click();
  const popup = await opened;
  await popup.waitForURL(url => url.searchParams.get("topic") === topic.id && url.searchParams.get("section") === "research");
});

// --- US-005: Generate draft in the guided studio section and New topic ----

/** Open the guided studio section from the Overview's header action. */
async function studioSection(t) {
  const opened = await setup(t);
  await opened.button("Generate draft").click();
  await opened.page.getByRole("region", { name: "Run consent" }).waitFor();
  return opened;
}

test("AC-10 cancelling the preview in the guided studio section shows one Generate draft button", async t => {
  const { page, button } = await studioSection(t);
  await button("Cancel preview").click();
  const generate = region(page).getByRole("button", { name: "Generate draft", exact: true });
  await generate.waitFor();
  assert.equal(await generate.count(), 1);
  assert.equal(await generate.evaluate(el => el.className), "primary");
  assert.equal(await page.getByRole("region", { name: "Run consent" }).count(), 0);
});

test("AC-11 activating that button sends a new prepare request", async t => {
  const { page, button, requests } = await studioSection(t);
  const prepares = () => requests.filter(r => r.path.endsWith("/studio/prepare"));
  assert.equal(prepares().length, 1);
  await button("Cancel preview").click();
  await region(page).getByRole("button", { name: "Generate draft", exact: true }).click();
  await page.getByRole("region", { name: "Run consent" }).waitFor();
  assert.equal(prepares().length, 2);
  assert.equal(prepares()[1].body.topic, undefined, "the section asks for a fresh preview, not a new topic");
  assert.equal(requests.filter(r => r.path.endsWith("/studio/runs")).length, 0);
});

/** Open the New topic dialog with a typed title, ready to submit. */
async function newTopicDialog(t, title = "Synthetic manual topic") {
  const opened = await setup(t, {}, false);
  await opened.button("New topic").click();
  await opened.page.getByLabel("Title", { exact: true }).fill(title);
  return opened;
}

test("AC-12 activating Generate draft in the New topic dialog sends one prepare request with the typed title", async t => {
  const { button, page, requests } = await newTopicDialog(t, "Synthetic manual topic");
  const generate = button("Generate draft");
  await generate.waitFor();
  assert.equal(await generate.evaluate(el => el.className), "primary");
  await generate.click();
  await page.getByRole("region", { name: "Run consent" }).waitFor();
  const prepares = requests.filter(r => r.path.endsWith("/studio/prepare"));
  assert.equal(prepares.length, 1);
  assert.equal(prepares[0].body.topic.title, "Synthetic manual topic");
  assert.equal(requests.filter(r => r.method === "POST" && r.path === "/topics").length, 0);
});

test("AC-13 pressing Enter in the New topic title field sends one POST /api/topics", async t => {
  const { page, requests } = await newTopicDialog(t, "Synthetic typed topic");
  await page.getByLabel("Title", { exact: true }).press("Enter");
  await page.getByRole("heading", { name: "Synthetic typed topic", exact: true }).waitFor();
  const creates = requests.filter(r => r.method === "POST" && r.path === "/topics");
  assert.equal(creates.length, 1);
  assert.equal(creates[0].body.title, "Synthetic typed topic");
});

test("AC-14 pressing Enter in the New topic title field sends no prepare request", async t => {
  const { page, requests } = await newTopicDialog(t, "Synthetic typed topic");
  await page.getByLabel("Title", { exact: true }).press("Enter");
  await page.getByRole("heading", { name: "Synthetic typed topic", exact: true }).waitFor();
  assert.equal(requests.filter(r => r.path.endsWith("/studio/prepare")).length, 0);
  assert.equal(requests.filter(r => r.path.endsWith("/studio/runs")).length, 0);
});

test("SPEC-027 R4 the consent review shows the brand it sends", async t => {
  const brand = { id: "44444444-4444-4444-8444-000000000001", name: "Synthetic Brand", revision: 4, voice: "Calm.\nPlain.", readers: "Shop owners",
    examples: ["Synthetic example <b>post</b>."], avoidWords: ["leverage", "synergy"], avoidTopics: "Politics" };
  const { page } = await setup(t, { brand });
  await page.getByRole("button", { name: "Generate draft", exact: true }).first().click();
  const sent = page.getByRole("region", { name: "Brand being sent" });
  await sent.getByRole("heading", { name: "Brand: Synthetic Brand, version 4" }).waitFor();
  for (const text of ["Calm.", "Shop owners", "Synthetic example <b>post</b>.", "leverage, synergy", "Politics"]) assert.ok((await sent.innerText()).includes(text), text);
});

test("hints that are not what they should be never reach the page", async (t) => {
  for (const bad of [{ untold: 3 }, { wider: "x" }, { copied: [1] }, { long: { count: 1 } }]) {
    const errors = [], { page } = await setup(t, { current: run({ words: { typos: [], unfamiliar: ["marked"], ...bad } }), beforeOpen: (p) => p.on("pageerror", (e) => errors.push(e.message)) });
    page.on("pageerror", (e) => errors.push(e.message)); await page.getByRole("button", { name: /recheck|check again|retry/i }).first().waitFor();
    assert.equal(await page.getByText("not in the sources the AI read").count(), 0, JSON.stringify(bad)); assert.deepEqual(errors, []);
  }
});
test("the draft names sentences stronger than their source, copied words and long sentences", async (t) => {
  const words = { typos: [], unfamiliar: [], wider: ["Nothing <b>breaks</b>."], copied: ["the more memory you have"], untold: "a shop <i>computer</i>", long: { count: 9, of: 16, limit: 12 } };
  const post = { id: candidateId, runId, version: 1, inputDigest: "d", dependencies: [], citations: [], shape: 2, output: "Post", blocks: [{ kind: "plain", text: "Copy" }], short: "Copy", shortBlocks: [{ kind: "plain", text: "Copy" }] };
  const { page } = await setup(t, { current: run({ words, candidates: { brief: null, post, video: null } }) }), box = page.getByRole("region", { name: "Words to check" });
  await box.getByText("nothing in the draft clearly tells “a shop <i>computer</i>”.").waitFor(); await box.getByText("Stronger than its source?").waitFor(); await box.getByText("“Nothing <b>breaks</b>.”").waitFor(); await box.getByText("“the more memory you have”").waitFor(); await box.getByText("9 of 16 in the post have more than 12 words.").waitFor();
});

test("SPEC-027 R5 the review lists words the brand avoids", async t => {
  const post = { id: candidateId, runId, version: 1, inputDigest: "d", dependencies: [], citations: [], shape: 2, output: "Post", blocks: [{ kind: "plain", text: "Leverage" }], short: "Leverage", shortBlocks: [{ kind: "plain", text: "Leverage" }] };
  const { page } = await setup(t, { current: run({ words: { typos: [], unfamiliar: [], repeats: [], avoided: ["leverage"] }, candidates: { brief: null, post, video: null } }) });
  await page.getByText("Uses words this brand avoids: leverage").waitFor();
});
