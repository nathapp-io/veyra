import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE, TopicStorageUnavailableError } from "../dist/modules/topics/topic-store.js";

const T = "11111111-1111-4111-8111-111111111111";
const R = "22222222-2222-4222-8222-222222222222";
const J = "33333333-3333-4333-8333-333333333333";
const A = "44444444-4444-4444-8444-444444444444";
const L = "55555555-5555-4555-8555-555555555555";
const slots = { Hook:A, Setup:A, Change:A, Result:A, Takeaway:A, Audio:null };
const body = { slots };
const prefix = `/topics/${T}/outputs/Video/revisions/${R}/render-job`;
const job = { id:J, topicId:T, revisionId:R, slots, state:"queued", progress:0, receipt:null };

async function setup() {
  delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp(); await app.init();
  const store = app.get(TOPIC_STORE); const calls=[];
  const defaults = {
    queueRender: async()=>job, readRender: async()=>({job}), claimRender:async()=>null,
    reportRender:async()=>job,
  };
  for (const name of Object.keys(defaults)) {
    store[name] = (...args)=>{ calls.push([name,...args]); return defaults[name](...args); };
  }
  const inject=(method,url,payload)=>app.getHttpAdapter().getInstance().inject({method,url,...(payload===undefined?{}:{payload:JSON.stringify(payload)}),headers:{"content-type":"application/json"}});
  return {app,store,calls,inject};
}

test("US-004 routes validate, delegate exactly and envelope successful values", async()=>{
 const h=await setup(); try {
  let r=await h.inject("POST",prefix,body); assert.equal(r.statusCode,200); assert.deepEqual(r.json(),{ret:0,data:job}); assert.deepEqual(h.calls.pop(),["queueRender",T,R,slots]);
  r=await h.inject("GET",prefix); assert.deepEqual(r.json(),{ret:0,data:job}); assert.deepEqual(h.calls.pop(),["readRender",T,R]);
  h.store.readRender=async()=>({job:null}); r=await h.inject("GET",prefix); assert.deepEqual(r.json(),{ret:0,data:null});
  r=await h.inject("POST","/render-jobs/claim",{}); assert.deepEqual(r.json(),{ret:0,data:null}); assert.deepEqual(h.calls.pop(),["claimRender"]);
  r=await h.inject("POST",`/render-jobs/${J}/report`,{lease:L,progress:50}); assert.equal(r.statusCode,200); assert.deepEqual(h.calls.pop(),["reportRender",J,L,50]);
  await h.inject("POST",`/render-jobs/${J}/report`,{lease:L,progress:100}); assert.deepEqual(h.calls.pop(),["reportRender",J,L,100]);
 } finally {await h.app.close();}
});

test("US-004 rejects malformed paths and exact body/slot shapes before delegation", async()=>{
 const h=await setup(); try {
  for (const url of ["/topics/bad/outputs/Video/revisions/"+R+"/render-job",`/topics/${T}/outputs/Video/revisions/bad/render-job`]) assert.equal((await h.inject("GET",url)).statusCode,400);
  assert.equal((await h.inject("POST","/render-jobs/bad/report",{lease:L,progress:50})).statusCode,400);
  const badBodies=[null,[],{}, {slots:undefined}, {slots,extra:true}, {slots:{...slots,Other:A}}, {slots:{...slots,Hook:"AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"}}, {slots:{...slots,Audio:2}}];
  for (const b of badBodies) assert.equal((await h.inject("POST",prefix,b)).statusCode,400,JSON.stringify(b));
  for (const b of [null,[],{extra:1},{lease:L},{lease:L,progress:75},{lease:"AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",progress:50},{lease:L,progress:"50"}]) assert.equal((await h.inject("POST",`/render-jobs/${J}/report`,b)).statusCode,400,JSON.stringify(b));
  assert.equal((await h.inject("POST","/render-jobs/claim",{extra:1})).statusCode,400);
  assert.deepEqual(h.calls,[]);
 } finally {await h.app.close();}
});

test("US-004 maps null resources, conflicts and storage outages", async()=>{
 const h=await setup(); try {
  h.store.queueRender=async()=>null; assert.equal((await h.inject("POST",prefix,body)).statusCode,404);
  h.store.readRender=async()=>null; assert.equal((await h.inject("GET",prefix)).statusCode,404);
  h.store.reportRender=async()=>null; assert.equal((await h.inject("POST",`/render-jobs/${J}/report`,{lease:L,progress:50})).statusCode,404);
  h.store.queueRender=async()=>({conflict:true}); assert.equal((await h.inject("POST",prefix,body)).statusCode,409);
  h.store.reportRender=async()=>({conflict:true}); assert.equal((await h.inject("POST",`/render-jobs/${J}/report`,{lease:L,progress:50})).statusCode,409);
  for(const name of ["queueRender","readRender","claimRender","reportRender"]) h.store[name]=async()=>{throw new TopicStorageUnavailableError();};
  const results=[await h.inject("POST",prefix,body),await h.inject("GET",prefix),await h.inject("POST","/render-jobs/claim",{}),await h.inject("POST",`/render-jobs/${J}/report`,{lease:L,progress:50})];
  for(const r of results){assert.equal(r.statusCode,503);assert.equal(r.json().ret,-503);assert.equal(r.body.includes("postgres"),false);}
 } finally {await h.app.close();}
});
