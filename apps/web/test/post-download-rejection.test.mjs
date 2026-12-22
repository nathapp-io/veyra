import test from "node:test";
import assert from "node:assert/strict";
import { studio, post, choice, revisionEntry, revisionView, approved } from "./outputs-browser.mjs";

const base = id => revisionView(id, "Post", { history:[revisionEntry({topicId:id,kind:"Post",version:2,briefVersion:2,text:"saved",revision:2,editorial:approved()})], choices:[choice(2)] });
const waitGet = (page,id) => page.waitForResponse(r => new URL(r.url()).pathname===`/api/topics/${id}/outputs/Post/revisions` && r.request().method()==="GET");

test("AC-9–14: failed, malformed, stale, unordered or ineligible fresh reads never download", async t => {
 const scenarios = [
  ["http", async ({route})=>route.fulfill({status:503,body:"no"})],
  ["json", async ({route})=>route.fulfill({status:200,body:"{"})],
  ["ret", async ({route})=>route.fulfill({status:200,body:JSON.stringify({ret:-1,data:base("x")})})],
  ["missing", async ({route})=>route.fulfill({status:200,body:JSON.stringify({ret:0})})],
  ["identity", async ({route,topicId})=>route.fulfill({status:200,body:JSON.stringify({ret:0,data:{...base(topicId),topicId:"different"}})})],
  ["empty", async ({route,topicId})=>route.fulfill({status:200,body:JSON.stringify({ret:0,data:revisionView(topicId,"Post")})})],
  ["zero version", async ({route,topicId})=>{const v=base(topicId);v.history[0].revision.version=0;return route.fulfill({status:200,body:JSON.stringify({ret:0,data:v})})}],
  ["bad order", async ({route,topicId})=>{const v=base(topicId);v.history.push(revisionEntry({topicId,kind:"Post",version:3,briefVersion:3,text:"older",revision:3}));return route.fulfill({status:200,body:JSON.stringify({ret:0,data:v})})}],
  ...["id","version","snapshotId","text"].map(key=>[key,async ({route,topicId})=>{const v=base(topicId);if(key==="id")v.history[0].revision.id="88888888-8888-4888-8888-000000000099";else if(key==="version")v.history[0].revision.version=3;else if(key==="snapshotId")v.history[0].revision.snapshotId="77777777-7777-4777-8777-000000000099";else v.history[0].revision.text="changed";return route.fulfill({status:200,body:JSON.stringify({ret:0,data:v})})}]),
  ["not approved", async ({route,topicId})=>{const v=base(topicId);delete v.history[0].editorial;return route.fulfill({status:200,body:JSON.stringify({ret:0,data:v})})}],
  ["flagged", async ({route,topicId})=>{const v=base(topicId);v.history[0].needsReview=true;return route.fulfill({status:200,body:JSON.stringify({ret:0,data:v})})}],
 ];
 for (const [name,respond] of scenarios) {
  const topic=post(200+scenarios.indexOf(scenarios.find(x=>x[0]===name)),name);
  let gets=0;
  const h=await studio(t,{active:[topic],views:{[`${topic.id}:Post`]:base(topic.id)},intercept:async args=>{
   if(args.request.method()!=="GET"||args.url.pathname!==`/api/topics/${topic.id}/outputs/Post/revisions`||gets++===0)return false;
   await respond({...args,topicId:topic.id}); return true;
  }});
  await h.waitForCollection([topic.id]);const initial=waitGet(h.page,topic.id);await h.openOutputs(topic.id);await initial;
  const downloads=[];h.page.on("download",d=>downloads.push(d));const fresh=waitGet(h.page,topic.id);await h.outputs().getByRole("button",{name:"Markdown",exact:true}).click();await fresh;await h.page.waitForTimeout(30);
  assert.equal(downloads.length,0,name);
  await h.closeDetail();
 }
});
