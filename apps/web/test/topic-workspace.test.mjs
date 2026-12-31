import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { studio, both, ok, revisionView, revisionEntry, choice } from "./outputs-browser.mjs";

const topic = both(24, "One chart, two inputs", "Documentary");
const scenes = [1,2,3,4,5].map(i=>({
  seconds: i, line: "Line "+i, caption: "Text <"+i+"> & data", note: "Shot "+i,
}));
const text = "VeyraStoryboard/1\n"+JSON.stringify({style:"Documentary", scenes});
const saved = revisionEntry({topicId:topic.id,kind:"Video",version:1,briefVersion:1,text});
async function setup(t,width) {
  const h = await studio(t,{
    width, active:[topic],
    views:{
      [topic.id+":Video"]:revisionView(topic.id,"Video",{history:[saved],choices:[choice(1)]}),
      [topic.id+":Post"]:revisionView(topic.id,"Post",{choices:[choice(1)]}),
    },
    async intercept({route,url}){
      if (url.pathname.endsWith("/brief")) {
        await route.fulfill(ok({verified:[],history:[]}));
        return true;
      }
      if (url.pathname==="/api/ai/options") {
        await route.fulfill(ok({pairs:[]}));
        return true;
      }
    },
  });
  await h.waitForCollection([topic.id]);
  return h;
}

for (const width of [390,768,1440]) test("Generate opens a shareable topic page at "+width,async t=>{
  const {page,button,requests}=await setup(t,width);
  await button("Production tools").click();
  const preview=page.locator('[data-role="timing-preview"]');
  await preview.waitFor();
  assert.equal(await page.locator('dialog[open]').count(),0);
  assert.equal(new URL(page.url()).searchParams.get('topic'),topic.id);
  assert.equal(new URL(page.url()).searchParams.get('section'),'generate');
  await page.reload();
  await preview.waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.getByText(/No AI model is connected/).waitFor();
  await page.getByLabel("Storyboard time").press("End");
  await preview.getByText("Line 5").waitFor();
  const download=page.waitForEvent("download");
  await button("Generate captions (.vtt)").click();
  const vtt=await readFile(await (await download).path(),"utf8");
  assert.match(vtt,/00:00:10.000 --> 00:00:15.000\nText &lt;5&gt; &amp; data/);
  assert.equal(requests.every(r=>r.method==="GET"),true);
  await button("Overview").click();
  await button("Storyboard").click();
  await page.locator('[data-role="storyboard-preview"]').waitFor();
  await button("Back to Topics").click();
  await page.locator(".open-topic").waitFor();
});

test("browser Back and workspace links protect unsaved changes",async t=>{
  const {page,openTopic,button}=await setup(t,390);
  await openTopic(topic.id);
  await button("Post").click();
  const draft=page.getByRole("textbox",{name:"Draft"});
  await draft.fill("Keep this");
  const messages=[];
  page.on("dialog",async d=>{messages.push(d.message());await d.dismiss()});
  await button("Media").click();
  assert.equal(await draft.inputValue(),"Keep this");
  await page.goBack();
  await page.waitForFunction(()=>location.search.includes("topic="));
  assert.equal(await draft.inputValue(),"Keep this");
  assert.equal(messages.length,2);
});

test("an approved script guides the creator to a ready continuous take and missing visuals", async t => {
  const rev = saved.revision.id;
  const view = revisionView(topic.id,"Video",{
    history:[{...saved,editorial:{status:"Approved"}}],choices:[choice(1)],
  });
  const {button,page,openTopic,requests} = await studio(t,{
    width:390, active:[topic], views:{[topic.id+":Video"]:view},
    async intercept({route,url}) {
      if (url.pathname.endsWith("/previews")) {
        await route.fulfill(ok({visuals:Array(5).fill("photo"), visualMimes:Array(5).fill("image/png"), selected:Array(5).fill(null),
          latest:null,lastReady:null,audioId:null}));
      } else if (url.pathname.endsWith("/narration")) {
        await route.fulfill(ok({takes:[{
          id:"11111111-1111-4111-8111-111111111111",revisionId:rev,beat:"Continuous",
          voice:"Puck",speed:95,state:"ready",seed:10,
        }],selected:{Hook:null,Setup:null,Change:null,Result:null,Takeaway:null}}));
      } else if (url.pathname.endsWith("/audio")) {
        await route.fulfill({status:404});
      } else return false;
      return true;
    },
  });
  await openTopic(topic.id);
  await button("Storyboard").click();
  const guide=page.locator('[data-role="production-guide"]');
  await guide.waitFor();
  assert.match(await guide.innerText(),/Script approved/);
  assert.match(await guide.innerText(),/0\/5 MP4 clips/);
  await button("Listen to narration").click();
  const player=page.getByLabel("Continuous narration",{exact:true});
  await player.waitFor();
  await player.evaluate(el=>{
    Object.defineProperty(el,"duration",{value:9});
    el.dispatchEvent(new Event("loadedmetadata"));
  });
  await page.getByText(/ends 6.0s early/).waitFor();
  assert.equal(requests.every(r=>r.method==="GET"),true);
});

test("Library shows independent output heads and refreshes evidence on return",async t=>{
  const row={id:topic.id,hasSource:true,verified:true,brief:1,Post:{version:2,status:"Approved",needsReview:false},Video:null};
  let reads=0;
  const h=await studio(t,{width:320,active:[topic,both(27,"Other")],
    views:{[topic.id+":Video"]:revisionView(topic.id,"Video",{choices:[choice(1)]})},
    async intercept({route,url}){
      if(url.pathname!=="/api/topic-progress")return false;
      reads++;
      const legacy = {...row, id:both(27,"Other").id, Post:{...row.Post,status:"Drafting"}};
      await route.fulfill(ok([row,legacy]));
      return true;
    }});
  const {page}=h;
  await page.getByText("Approved",{exact:true}).waitFor();
  assert.equal(reads,1);
  assert.equal(await page.locator("h1").first().evaluate(e=>e.offsetHeight < 48),true);
  await page.getByLabel("List view").click();
  await page.getByText("Start storyboard →",{exact:true}).click();
  await page.getByText("Video editor",{exact:true}).waitFor();
  row.Post.needsReview=true;
  await page.getByRole("button",{name:"Back to Topics",exact:true}).click();
  await page.getByText("Needs recheck",{exact:true}).waitFor();
  assert.equal(await page.getByText("Approved",{exact:true}).count(),0);
  assert.ok(await page.getByText("Recheck evidence →").isVisible());
});

test("Approved scripts only offer video review after a ready storyboard preview",async t=>{
  const Video={version:1,status:"Approved",needsReview:false};
  const row={id:topic.id,hasSource:true,verified:true,brief:1,Post:{...Video},Video};
  const {page}=await studio(t,{active:[topic],async intercept({route,url}){
    if(url.pathname!=="/api/topic-progress")return false;
    await route.fulfill(ok([row]));
    return true;
  }});
  await page.getByText("Start storyboard →",{exact:true}).waitFor();
  Video.storyboard=true;
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await page.getByText("Prepare preview →",{exact:true}).waitFor();
  Video.previewReady=true;
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await page.getByText("Review video →",{exact:true}).waitFor();
});
