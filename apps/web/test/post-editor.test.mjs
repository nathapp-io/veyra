import test from "node:test";
import assert from "node:assert/strict";
import {
  studio, post, both, choice, revisionEntry, revisionView, snapshotId,
  revisionId, ok, httpError, settled, writePlainText } from "./outputs-browser.mjs";

const endpoint = (topic, kind = "Post") => `/api/topics/${topic.id}/outputs/${kind}/revisions`;
const wait = (page, path, method = "GET") => page.waitForResponse((r) => new URL(r.url()).pathname === path && r.request().method() === method);
async function open(t, topic, view, extra = {}) {
  const h = await studio(t, { active: [topic], views: { [`${topic.id}:Post`]: view }, ...extra });
  await h.waitForCollection([topic.id]);
  const loaded = wait(h.page, endpoint(topic));
  await h.openOutputs(topic.id);
  await loaded;
  await h.page.waitForFunction(
    () =>
      !document
        .querySelector('[data-role="outputs"]')
        ?.textContent?.includes("Loading revisions…"),
  );
  return h;
}
function entry(topic, version, text, snapshot = version) {
  return revisionEntry({ topicId: topic.id, kind: "Post", version, briefVersion: snapshot, text, revision: version, snapshot });
}

test("AC-1/2: Post editor labels reflect standalone and Both formats", async (t) => {
  for (const [topic, label] of [[post(1, "Standalone"), "Standalone"], [both(2, "Companion"), "Companion post"]]) {
    const h = await open(t, topic, revisionView(topic.id, "Post", { choices: [choice(1)] }));
    assert.equal(await h.outputs().getByRole("heading", { name: "Post editor" }).count(), 1);
    assert.equal(await h.outputs().getByText(label, { exact: true }).count(), 1);
  }
});

test("AC-3: Post with empty history opens with an empty Markdown draft", async (t) => {
  const topic = post(13, "Empty draft");
  const h = await open(t, topic, revisionView(topic.id, "Post", { history: [], choices: [choice(1)] }));
  const draft = h.outputs().locator('[data-role="outputs-draft"]');
  assert.equal(await draft.inputValue(), "");
  assert.match(await h.outputs().locator('[data-role="outputs-markdown-note"]').textContent(), /Markdown.*plain text/);
});

test("AC-3/4: Post textarea is labeled Markdown and hydrates literal head source", async (t) => {
  const topic = post(3, "Hydrate");
  const source = "# Title\n\n<b>literal</b> & text";
  const h = await open(t, topic, revisionView(topic.id, "Post", { history: [entry(topic, 2, source), entry(topic, 1, "old")], choices: [choice(2)] }));
  const draft = h.outputs().locator('[data-role="outputs-draft"]');
  assert.equal(await draft.inputValue(), source);
  assert.equal(await h.outputs().getByLabel("Draft", { exact: true }).getAttribute("id"), "outputs-draft");
  assert.match(await h.outputs().locator('[data-role="outputs-markdown-note"]').textContent(), /Markdown.*plain text/);
});

test("AC-5/9: fresh populated and matching held draft leave without discard", async (t) => {
  const topic = post(4, "Clean");
  const dialogs = [];
  const h = await open(t, topic, revisionView(topic.id, "Post", { history: [entry(topic, 2, "Saved")], choices: [choice(2)] }));
  h.page.on("dialog", d => { dialogs.push(d.message()); void d.dismiss(); });
  await h.outputs().getByRole("button", { name: "Back to topic" }).click();
  assert.deepEqual(dialogs, []);
});

test("AC-6: clean Post draft follows the latest reloaded head", async (t) => {
  const topic = post(5, "Reload");
  const h = await open(t, topic, revisionView(topic.id, "Post", { history: [entry(topic, 2, "r2")], choices: [choice(2)] }));
  h.fixture.setView(topic.id, "Post", revisionView(topic.id, "Post", { history: [entry(topic, 3, "r3"), entry(topic, 2, "r2")], choices: [choice(2)] }));
  const refreshed = wait(h.page, endpoint(topic));
  await h.outputs().getByRole("button", { name: "Reload drafts" }).click(); await refreshed;
  // The reply arrives before the page commits it, so wait for the new draft.
  await h.page.waitForFunction(() => document.querySelector('[data-role="outputs-draft"]')?.value === "r3");
});

test("AC-7/8: first delayed response preserves typed text and Reload preserves held edits", async (t) => {
  const topic = post(6, "Held"); const gate = Promise.withResolvers(); let delay = true;
  const first = revisionView(topic.id, "Post", { history: [entry(topic, 2, "r2")], choices: [choice(2)] });
  const h = await studio(t, { active: [topic], views: { [`${topic.id}:Post`]: first }, intercept: async ({route, request, url}) => { if (delay && request.method()==="GET" && url.pathname===endpoint(topic)) { await gate.promise; await route.fulfill(ok(first)); return true; } return false; } });
  await h.waitForCollection([topic.id]); const request = h.page.waitForRequest(r => new URL(r.url()).pathname===endpoint(topic)); await h.openOutputs(topic.id); await request;
  const draft = h.outputs().locator('[data-role="outputs-draft"]'); await draft.fill("typed while loading"); gate.resolve(); await h.page.waitForFunction(() => document.querySelector('[data-role="outputs-draft"]')?.value === "typed while loading");
  h.fixture.setView(topic.id, "Post", revisionView(topic.id, "Post", { history: [entry(topic, 3, "r3")], choices: [choice(2)] }));
  const refreshed=wait(h.page, endpoint(topic)); await h.outputs().getByRole("button", {name:"Reload drafts"}).click(); await refreshed;
  assert.equal(await draft.inputValue(), "typed while loading"); delay = false;
});

test("AC-9: matching held text becomes clean when Reload confirms it as head", async (t) => {
  const topic=post(12,"Matching head");
  const h=await open(t,topic,revisionView(topic.id,"Post",{history:[entry(topic,2,"old")],choices:[choice(1)]}));
  const draft=h.outputs().locator('[data-role="outputs-draft"]'); await draft.fill("confirmed held text");
  h.fixture.setView(topic.id,"Post",revisionView(topic.id,"Post",{history:[entry(topic,3,"confirmed held text")],choices:[choice(1)]}));
  const refreshed=wait(h.page,endpoint(topic)); await h.outputs().getByRole("button",{name:"Reload drafts"}).click(); await refreshed; await settled(h.page);
  const dialogs=[]; h.page.on("dialog",d=>{dialogs.push(d.message());void d.dismiss();});
  await h.outputs().getByRole("button",{name:"Back to topic"}).click(); assert.deepEqual(dialogs,[]);
});

test("AC-10: late Post read cannot alter Video draft", async (t) => {
  const topic = both(7, "Kinds"); const gate=Promise.withResolvers(); const postView=revisionView(topic.id,"Post",{history:[entry(topic,1,"Post")],choices:[choice(1)]});
  const h=await studio(t,{active:[topic],views:{[`${topic.id}:Post`]:postView,[`${topic.id}:Video`]:revisionView(topic.id,"Video",{choices:[choice(1)]})},intercept:async({route,url})=>{if(url.pathname===endpoint(topic)){await gate.promise;await route.fulfill(ok(postView));return true;}return false;}});
  await h.waitForCollection([topic.id]); const req=h.page.waitForRequest(r=>new URL(r.url()).pathname===endpoint(topic)); await h.openOutputs(topic.id); await req;
  const loaded=wait(h.page,endpoint(topic,"Video")); await h.outputs().getByRole("button",{name:"Video"}).click(); await loaded; await writePlainText(h.page); const draft=h.outputs().locator('[data-role="outputs-draft"]'); await draft.fill("Video stays"); gate.resolve(); await h.page.waitForTimeout(100); assert.equal(await draft.inputValue(),"Video stays");
});

test("AC-11/12: saves Post with exact selected brief and Post head", async (t) => {
  for (const [topic, history, text, snap, head] of [
    [post(8,"Empty save"), [], "# Title", 1, null],
    [both(9,"Post save"), [entry(both(9,"Post save"),1,"P1")], "Copy", 2, revisionId(1)],
  ]) {
    const h=await open(t,topic,revisionView(topic.id,"Post",{history,choices:[choice(2),choice(1)]}));
    const draft=h.outputs().locator('[data-role="outputs-draft"]'); await draft.fill(text); await h.outputs().locator('[data-role="outputs-brief"]').selectOption(snapshotId(snap));
    const saved=wait(h.page,endpoint(topic),"POST"); await h.outputs().getByRole("button",{name:"Save draft"}).click(); assert.equal((await saved).status(),201);
    assert.deepEqual(JSON.parse(h.requests.filter(r=>r.method==="POST")[0].body),{snapshotId:snapshotId(snap),expectedHeadId:head,text});
  }
});

test("AC-13/14: rejected save reload retains clean prior head and prompts on exit", async (t) => {
  const topic=post(10,"Conflict"); const r3=revisionView(topic.id,"Post",{history:[entry(topic,3,"r3")],choices:[choice(2),choice(1)]}); const r4=revisionView(topic.id,"Post",{history:[entry(topic,4,"r4"),entry(topic,3,"r3")],choices:[choice(2),choice(1)]});
  const h=await open(t,topic,r3,{intercept:async({route,request,url,fixture})=>{if(request.method()==="POST"&&url.pathname===endpoint(topic)){fixture.setView(topic.id,"Post",r4);await route.fulfill(httpError(409));return true;}return false;}});
  const draft=h.outputs().locator('[data-role="outputs-draft"]'); await h.page.waitForFunction(() => !document.querySelector('[data-role="outputs-save"]')?.disabled); await h.outputs().locator('[data-role="outputs-brief"]').selectOption(snapshotId(1)); await h.outputs().getByRole("button",{name:"Save draft"}).click(); await h.outputs().locator('[data-role="outputs-save-error"]').waitFor();
  const reload=wait(h.page,endpoint(topic)); await h.outputs().getByRole("button",{name:"Reload drafts"}).click(); await reload; await settled(h.page); assert.equal(await draft.inputValue(),"r3");
  const dialogs=[]; h.page.on("dialog",d=>{dialogs.push(d.message());void d.dismiss();}); await h.outputs().getByRole("button",{name:"Back to topic"}).click(); assert.equal(dialogs.length,1);
});

test("AC-15: phone layout places editor before history", async (t) => {
  const topic=post(11,"Mobile"); const h=await open(t,topic,revisionView(topic.id,"Post",{choices:[choice(1)]}),{width:390});
  const panels=h.outputs().locator('[data-role="outputs-panel"]'); assert.equal(await panels.nth(0).getAttribute("aria-label"),"Brief and draft"); assert.equal(await panels.nth(1).getAttribute("aria-label"),"Revision history");
  assert.equal(await panels.nth(0).evaluate(el=>el.getBoundingClientRect().top < el.nextElementSibling.getBoundingClientRect().top),true);
});
