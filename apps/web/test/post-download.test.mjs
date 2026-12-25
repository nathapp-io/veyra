import test from "node:test";
import assert from "node:assert/strict";
import { studio, both, post, choice, revisionEntry, revisionView, approved, inReview, revisionId, snapshotId, settled } from "./outputs-browser.mjs";

const eligible = (topicId, text = "# Saved post") => revisionView(topicId, "Post", {
  history: [revisionEntry({ topicId, kind: "Post", version: 2, briefVersion: 2, text, revision: 2, editorial: approved() })],
  choices: [choice(2)],
});
const waitRead = (page, topicId) => page.waitForResponse(r => new URL(r.url()).pathname === `/api/topics/${topicId}/outputs/Post/revisions` && r.request().method() === "GET");

 test("AC-1: archived Both approved Post review exposes Markdown then Plain text", async t => {
  const topic = both(90, "Archived both");
  const { page, outputs, showCollection, waitForCollection } = await studio(t, { archived: [topic], views: { [`${topic.id}:Post`]: eligible(topic.id), [`${topic.id}:Video`]: revisionView(topic.id, "Video", {history:[revisionEntry({topicId:topic.id,kind:"Video",version:1,briefVersion:1,text:"v",revision:1})],choices:[choice(1)]}) } });
  await waitForCollection([]); await showCollection("Archive"); await waitForCollection([topic.id]);
  const loaded = waitRead(page, topic.id); await page.locator(`[data-topic-id="${topic.id}"]`).getByRole("button", {name:/^Open /}).click(); await page.getByRole("button", {name:"Outputs", exact:true}).click(); await loaded; await settled(page);
  const region = outputs().getByRole("region", {name:"Post r2 Private review"});
  assert.deepEqual(await region.getByRole("button").allTextContents(), ["Markdown", "Plain text"]);
});

test("AC-2: only unflagged approved head has download controls", async t => {
  const cases = [
    ["empty", revisionView("", "Post")],
    ["draft", revisionView("", "Post", {history:[revisionEntry({topicId:"",kind:"Post",version:1,briefVersion:1,text:"d",revision:1})]})],
    ["review", revisionView("", "Post", {history:[revisionEntry({topicId:"",kind:"Post",version:1,briefVersion:1,text:"r",revision:1,editorial:inReview()})]})],
    ["flagged", revisionView("", "Post", {history:[revisionEntry({topicId:"",kind:"Post",version:1,briefVersion:1,text:"a",revision:1,needsReview:true,editorial:approved()})]})],
    ["changes requested", revisionView("", "Post", {history:[revisionEntry({topicId:"",kind:"Post",version:1,briefVersion:1,text:"c",revision:1,editorial:{status:"Changes requested",note:"fix"}})]})],
    ["historical approved", revisionView("", "Post", {history:[revisionEntry({topicId:"",kind:"Post",version:2,briefVersion:2,text:"draft head",revision:2}),revisionEntry({topicId:"",kind:"Post",version:1,briefVersion:1,text:"old approval",revision:1,editorial:approved()})]})],
    ["approved", null],
  ];
  const topics = cases.map(([,], i) => post(100+i, `topic ${i}`));
  const views = {};
  cases.forEach(([name, view], i) => { const topic=topics[i]; if(name === "approved") views[`${topic.id}:Post`]=eligible(topic.id); else { const mapped=structuredClone(view); mapped.topicId=topic.id; mapped.history.forEach(e=>e.revision.topicId=topic.id); views[`${topic.id}:Post`]=mapped; } });
  const h=await studio(t,{active:topics,views}); await h.waitForCollection(topics.map(x=>x.id));
  for (const topic of topics) { const loaded=waitRead(h.page,topic.id); await h.openOutputs(topic.id); await loaded; await settled(h.page); const count=await h.outputs().locator('[data-role="post-download-actions"] button').count(); assert.equal(count, topic===topics[topics.length-1]?2:0); await h.closeDetail(); }
});

test("AC-2: Approved Video head has no Post download controls", async t => {
 const topic={...both(130,"Video approval"),format:"Video"};
 const view=revisionView(topic.id,"Video",{history:[revisionEntry({topicId:topic.id,kind:"Video",version:1,briefVersion:1,text:"approved video",revision:1,editorial:approved()})],choices:[choice(1)]});
 const h=await studio(t,{active:[topic],views:{[`${topic.id}:Video`]:view}}); await h.waitForCollection([topic.id]);
 const loaded=h.page.waitForResponse(r=>new URL(r.url()).pathname===`/api/topics/${topic.id}/outputs/Video/revisions`);
 await h.openOutputs(topic.id); await loaded; await settled(h.page);
 assert.equal(await h.outputs().locator('[data-role="post-download-actions"]').count(),0);
 assert.equal(await h.outputs().getByRole("button",{name:"Markdown",exact:true}).count(),0);
});

test("AC-4,5: formatter spy receives each fresh checked revision exactly once", async t => {
 const topic=post(131,"Spy revision"); const view=eligible(topic.id,"checked text");
 const h=await studio(t,{active:[topic],views:{[`${topic.id}:Post`]:view}}); await h.waitForCollection([topic.id]);const loaded=waitRead(h.page,topic.id);await h.openOutputs(topic.id);await loaded;await settled(h.page);
 await h.page.evaluate(()=>{window.__formatCalls=[];window.__veyraPostExportFormatter=(revision,format)=>{window.__formatCalls.push({revision,format});return {filename:`spy-${format}.txt`,blob:new Blob([revision.text])}}});
 for(const [label,format] of [["Markdown","md"],["Plain text","txt"]]) {const read=waitRead(h.page,topic.id);await h.outputs().getByRole("button",{name:label,exact:true}).click();await read;await settled(h.page);}
 const calls=await h.page.evaluate(()=>window.__formatCalls);
 assert.equal(calls.length,2);assert.deepEqual(calls.map(call=>call.format),["md","txt"]);
 for(const call of calls) assert.deepEqual(call.revision,{id:revisionId(2),topicId:topic.id,snapshotId:snapshotId(2),kind:"Post",version:2,text:"checked text"});
});

test("AC-3,6,8,15: fresh no-store read exports saved head, preserves dirty draft and revokes URL", async t => {
 const topic=post(110,"Export"); const view=eligible(topic.id,"# Saved body"); const h=await studio(t,{active:[topic],views:{[`${topic.id}:Post`]:view}}); await h.waitForCollection([topic.id]); const loaded=waitRead(h.page,topic.id); await h.openOutputs(topic.id); await loaded; await settled(h.page);
 await h.outputs().locator('[data-role="post-download-actions"]').waitFor();
 const draft=h.outputs().locator('[data-role="outputs-draft"]'); await draft.fill("unsaved editor text");
 await h.page.evaluate(()=>{ const orig=URL.revokeObjectURL.bind(URL); URL.revokeObjectURL=(u)=>{window.__revoked=(window.__revoked||0)+1; orig(u)}; const fetchOrig=window.fetch.bind(window); window.__fetchOptions=[]; window.fetch=(input,init)=>{window.__fetchOptions.push(init); return fetchOrig(input,init)} });
 const downloads=[]; h.page.on("download", d=>downloads.push(d));
 const fresh=waitRead(h.page,topic.id); const saved=h.page.waitForEvent("download"); await h.outputs().getByRole("button",{name:"Markdown",exact:true}).click(); await fresh; await saved; await settled(h.page);
 assert.equal(h.requests.filter(r=>r.path===`/api/topics/${topic.id}/outputs/Post/revisions`&&r.method==="GET").length,2); assert.deepEqual(await h.page.evaluate(()=>window.__fetchOptions.at(-1)),{cache:"no-store"});
 assert.equal(await draft.inputValue(),"unsaved editor text"); assert.equal(downloads.length,1); assert.equal(downloads[0].suggestedFilename(),`topic-${topic.id}-post-r2.md`); const stream=await downloads[0].createReadStream(); const chunks=[]; for await (const chunk of stream) chunks.push(chunk); assert.equal(Buffer.concat(chunks).toString("utf8"),"# Saved body"); assert.equal(await h.page.evaluate(()=>window.__revoked),1); assert.match(JSON.stringify(h.requests),/GET/); assert.equal(h.requests.some(r=>r.method==="POST"),false);
});

test("AC-4,5,7: both formats dispatch the saved revision and plain text conversion", async t => {
 const topic=post(120,"Format"); const h=await studio(t,{active:[topic],views:{[`${topic.id}:Post`]:eligible(topic.id,"[A](https://a.test)")}}); await h.waitForCollection([topic.id]); const loaded=waitRead(h.page,topic.id); await h.openOutputs(topic.id); await loaded; await settled(h.page);
 const records=[]; h.page.on("download",d=>records.push(d));
 for(const label of ["Markdown","Plain text"]) { const fresh=waitRead(h.page,topic.id); const saved=h.page.waitForEvent("download"); await h.outputs().getByRole("button",{name:label,exact:true}).click(); await fresh; await saved; await settled(h.page); }
 assert.deepEqual(records.map(d=>d.suggestedFilename()),[`topic-${topic.id}-post-r2.md`,`topic-${topic.id}-post-r2.txt`]); const stream=await records[1].createReadStream(); const chunks=[]; for await (const chunk of stream) chunks.push(chunk); assert.equal(Buffer.concat(chunks).toString("utf8"),"A (https://a.test)");
});
