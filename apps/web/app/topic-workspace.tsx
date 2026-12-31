import { ProductionGuide } from "./production-guide";
import { useEffect, useState } from "react";
import type { AiOptions, BriefView, RevisionView, Topic, TopicProgress } from "@veyra/contracts";
import { captionCues, decodeStoryboard, storyboardSceneName, type Storyboard } from "./storyboard";

export type Destination = "studio" | "view" | "research" | "brief" | "outputs" | "post" | "video" | "media" | "narration" | "preview" | "generate";
export type Go = (target: Destination) => void;

const sections = [
  ["research", "Research", "Sources & verified claims", "M11 4a7 7 0 1 0 .01 14A7 7 0 0 0 11 4M16 16l5 5"],
  ["brief", "Brief", "Direction & evidence", "M5 3h14v18H5zM9 8h6M9 12h6M9 16h3"],
  ["post", "Post", "Write & review copy", "M4 16 17 3l4 4L8 20H4zM14 6l4 4"],
  ["video", "Storyboard", "Scenes, timing & captions", "M3 5h18v14H3zM9 5v14M15 5v14"],
  ["media", "Media", "Images, clips & audio", "M3 4h18v16H3zM3 17l6-6 4 4 3-3 5 5M15 8h1"],
  ["narration", "Narration", "Voice, pace & takes", "M3 10v4M7 6v12M12 3v18M17 6v12M21 10v4"],
  ["preview", "Preview", "Render, review & export", "M5 3v18l16-9z"],
] as const;

export function TopicSections({topic, go, current, disabled}: {
  topic: Topic; go: Go; current: Destination; disabled: boolean;
}) {
  const overview = current === "view";
  useEffect(()=>{
    const active=document.querySelector<HTMLElement>('.topic-tabs [aria-current="page"]');
    if(active && active.offsetParent) active.scrollIntoView({block:"nearest",inline:"nearest"});
  },[current]);
  return <div className={overview ? "topic-grid" : "topic-tabs"} role="navigation" aria-label="Topic sections">
    {!overview && <button type="button" disabled={disabled} onClick={() => go("view")}>Overview</button>}
    {sections.map(([key, name, description, path]) => {
      if (key === "post" && topic.format === "Video") return null;
      if (topic.format === "Post" && !["research","brief","post"].includes(key)) return null;
      return <button type="button" key={key} aria-label={!overview && key === "post" ? "Post workspace" : name} disabled={disabled}
        aria-current={key === current ? "page" : undefined} onClick={() => go(key)}>
        {overview && <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={path}/></svg>}
        <span>{name}{overview && <small>{description}</small>}</span>
        {overview && <span className="topic-chevron" aria-hidden="true">›</span>}
      </button>;
    })}
  </div>;
}

async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, {signal,cache:"no-store"});
  if (!response.ok) throw Error("Read failed");
  const body = await response.json();
  if (body.ret !== 0 || !body.data) throw Error("Bad response");
  return body.data;
}

function time(seconds: number) {
  return new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23);
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], {type:"text/plain;charset=utf-8"}));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function TimingPreview({board}: {board: Storyboard}) {
  const [position,setPosition] = useState(0);
  const [playing,setPlaying] = useState(false);
  const duration = board.scenes.reduce((sum,scene)=>sum+scene.seconds, 0);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setPosition(t=>Math.min(duration,Math.round(t*10+1)/10)),100);
    return () => window.clearInterval(timer);
  },[playing,duration]);
  useEffect(() => {
    if (position === duration) setPlaying(false);
  },[position,duration]);
  let end = 0;
  const index = board.scenes.findIndex(scene => {
    end += scene.seconds;
    return position < end;
  });
  const current = index === -1 ? board.scenes.length-1 : index;
  const shot = board.scenes[current];
  const elapsed = position - (end - shot.seconds);
  const active = captionCues(shot)?.filter(cue => cue.start <= elapsed).at(-1);
  return <div className="studio-files" data-role="timing-preview">
    <h3>Storyboard timing · {duration}s</h3>
    <p>Silent preview of the saved script and captions</p>
    <div className="timing-shot">
      <small>{current+1} / {board.scenes.length} · {storyboardSceneName(current)}</small>
      <strong>{active?.text ?? shot.caption}</strong>
      <p>{shot.line}</p>
    </div>
    <div className="timing-controls">
      <button className="secondary" onClick={()=>{
        if (position===duration) setPosition(0);
        setPlaying(!playing);
      }}>{playing ? "Pause" : position===duration ? "Replay" : "Play"}</button>
      <input aria-label="Storyboard time" type="range" min={0} max={duration} step={0.1} value={position}
        onChange={event=>setPosition(event.target.valueAsNumber)} />
      <span>{position}s</span>
    </div>
  </div>;
}

function SceneFiles({board, id}: {board: Storyboard; id: string}) {
  let end = 0;
  const cues = board.scenes.map((scene,i) => {
    const {seconds,caption,line,note} = scene;
    const start = end;
    end += seconds;
    const parts = captionCues(scene) ?? [{start:0, text:caption}];
    const cue = parts.map((part,j) => {
      const text = part.text.trim().replace(/\s+/g," ").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
      return time(start+part.start)+" --> "+time(start+(parts[j+1]?.start ?? seconds))+"\n"+text;
    }).join("\n\n");
    return {cue,
      script: storyboardSceneName(i)+" · "+start+"–"+end+"s\n"+line+"\n"+note};
  });
  return <div className="studio-files">
    <h3>Storyboard files</h3>
    <p>{end} seconds · {board.scenes.length} scenes · Generated locally from the saved revision</p>
    <div className="outputs-actions">
      <button className="secondary" onClick={() => download(id+".vtt","WEBVTT\n\n"+cues.map(c=>c.cue).join("\n\n")+"\n")}>Generate captions (.vtt)</button>
      <button className="secondary" onClick={() => download(id+".txt",cues.map(c=>c.script).join("\n\n"))}>Generate script (.txt)</button>
    </div>
  </div>;
}

type Inputs = { brief: BriefView; video?: RevisionView; writing: boolean | null };

export function Generate({topic,go,progress}: {topic: Topic;go: Go;progress?: TopicProgress}) {
  const [inputs,setInputs] = useState<Inputs | null>(null);
  const [failed,setFailed] = useState(false);
  const [attempt,retry] = useState(0);
  const base = "/api/topics/"+encodeURIComponent(topic.id);
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    Promise.all([
      read<BriefView>(base+"/brief",signal),
      topic.format === "Post" ? undefined : read<RevisionView>(base+"/outputs/Video/revisions",signal),
      read<AiOptions>("/api/ai/options",signal).then(x=>x.pairs.length>0).catch(()=>null),
    ]).then(([brief,video,writing])=>{
      if (!Array.isArray(brief.history) || !Array.isArray(brief.verified) ||
        (video && (video.topicId !== topic.id || video.kind !== "Video" || !Array.isArray(video.history)))) throw Error();
      if (!signal.aborted) setInputs({brief,video,writing});
    }).catch(()=>{if (!signal.aborted) setFailed(true)});
    return () => controller.abort();
  },[base,topic.id,topic.format,attempt]);
  if (failed) return <div className="alert" role="alert">Could not check the saved inputs. <button onClick={()=>{setFailed(false);retry(attempt+1)}}>Retry</button></div>;
  if (!inputs) return <p role="status">Checking saved inputs…</p>;
  const head = inputs.video?.history[0];
  const decoded = head && decodeStoryboard(head.revision.text);
  const ready = inputs.brief.history.some(entry=>!entry.needsReview);
  return <section className="generate-area" aria-label="Generate">
    <h2>Work by hand</h2>
    <p>Choose what to make from your saved work. Generating files here keeps your drafts unchanged.</p>
    {(progress?.Post || progress?.Video) && <div className="outputs-actions">
      <button className="primary" type="button" onClick={()=>go("studio")}>Open guided draft</button>
    </div>}
    {!ready && <div className="studio-files">
      {inputs.brief.verified.length === 0 ? <>
        <h3>Start with a source</h3><p>Verify a claim before creating your first brief.</p>
        <button className="primary" onClick={()=>go("research")}>Add research</button>
      </> : <>
        <h3>{inputs.brief.verified.length} verified claims</h3>
        <button className="primary" onClick={()=>go("brief")}>Prepare brief</button>
      </>}
    </div>}
    {topic.format !== "Post" && (head && decoded?.kind==="storyboard" ?
      <>
        {head.editorial?.status === "Approved" && !head.needsReview ?
          <ProductionGuide key={head.revision.id} entry={head} board={decoded.storyboard} go={go}/> :
        <div className="studio-files">
          <h3>Video · Revision {head.revision.version}</h3>
          {head.needsReview && <p role="status">Check the evidence for this revision before rendering.</p>}
          <p>Choose a voice for narration or compose a preview with your assigned media. Both jobs use the local worker.</p>
          <div className="outputs-actions">
            <button className="primary" onClick={()=>go("narration")}>Set up narration</button>
            <button className="secondary" onClick={()=>go("preview")}>Set up render</button>
            <button className="secondary" onClick={()=>go("media")}>Assign media</button>
          </div>
        </div>}
        <TimingPreview board={decoded.storyboard}/>
        <SceneFiles board={decoded.storyboard} id={"veyra-"+head.revision.id}/>
      </> : <div className="studio-files">
        <h3>Video</h3><p>Save a storyboard to unlock narration, captions and rendering.</p>
        <button className="secondary" onClick={()=>go("video")}>Open storyboard</button>
      </div>)}
    {topic.format !== "Video" && <div className="studio-files">
      <h3>AI post draft</h3>
      <p>{inputs.writing===null?"Could not check Nax-AI.":!inputs.writing?"No AI model is connected. Configure a Nax-AI provider and model on the server to enable writing assistance.":ready?"Use Writing assistance in the Post editor to preview the request before sending.":"Save a current brief first."}</p>
      <button className="secondary" onClick={()=>go("post")}>Open post</button>
    </div>}
  </section>;
}
