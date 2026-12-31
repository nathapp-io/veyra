"use client";

import { useEffect, useRef, useState } from "react";
import type { OutputKind, RunView, StudioAction, StudioBlock, StudioCandidate, StudioChangeTarget, StudioCitation, StudioPackageSelection, StudioPrepare, StudioSceneGraphic } from "@veyra/contracts";
import { correctionBody, correctionChanged, StudioCorrection, StudioDrawingCorrection, UnsavedCorrection, type Correction } from "./studio-correction";
import { decodeStoryboard, storyboardSceneName } from "./storyboard";

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const uuid = (v: unknown): v is string => typeof v === "string" && /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(v);
const citation = (v: unknown) => object(v) && [v.id, v.excerptId, v.title, v.citation, v.quote].every(s => typeof s === "string") && (v.claimId === null || uuid(v.claimId));
const block = (v: unknown) => object(v) && typeof v.text === "string" && (v.kind === "plain" || (v.kind === "factual" && Array.isArray(v.citations) && v.citations.length > 0 && v.citations.every(s => typeof s === "string")));
/** Citation ids are only unique inside one candidate, so refs must resolve in it. */
const candidateBlock = (ids: Set<string>) => (v: unknown) =>
  block(v) && (object(v) && v.kind === "plain" || (object(v) && Array.isArray(v.citations) && v.citations.every(s => typeof s === "string" && ids.has(s))));
const refList = (ids: Set<string>) => (v: unknown) =>
  Array.isArray(v) && v.length > 0 && v.every(s => typeof s === "string" && ids.has(s));
/** Rendered artifacts are addressed by the immutable render job that served them. */
const RENDER_FILES = new Set(["video.mp4", "captions.vtt", "captions.srt", "cover.png"]);

/** Validate the untrusted review portion before either the run or review renders it. */
const sceneGraphic = (g: unknown): boolean => object(g) && ["layout", "title", "subtitle"].every(key => typeof g[key] === "string") &&
  Array.isArray(g.items) && g.items.every(item => object(item) && typeof item.name === "string" && typeof item.text === "string") &&
  (g.highlight === null || Number.isInteger(g.highlight));
/** Every word the scene drawing shows, so on-screen claims are reviewed like spoken ones. */
const onScreen = (g: StudioSceneGraphic): string => [g.title, g.subtitle, ...g.items.map(item => item.text ? `${item.name}: ${item.text}` : item.name)]
  .filter(Boolean).join(" · ");
export function validReviewArtifacts(v: Record<string, unknown>): boolean {
  if (!object(v.candidates) || !Array.isArray(v.citations) || !v.citations.every(citation) || !Array.isArray(v.files) ||
    !(v.renderJobId === undefined || v.renderJobId === null || uuid(v.renderJobId)) || !object(v.eligibility) ||
    !(v.footage === undefined || (Array.isArray(v.footage) && v.footage.every(i => Number.isInteger(i)))) ||
    ![v.eligibility.post, v.eligibility.video, v.eligibility.both].every(e => object(e) && typeof e.eligible === "boolean" && (e.blockedBy === null || typeof e.blockedBy === "string"))) return false;
  // A shape 1 candidate predates the assertion mappings, so it carries copy and
  // its recorded citations only; a shape 2 candidate names every reference.
  let postIds: Set<string> | null = null;
  for (const [key, output] of [["brief", "Brief"], ["post", "Post"], ["video", "Video"]]) {
    const c = v.candidates[key!];
    if (c === null) continue;
    if (!object(c) || c.output !== output || c.runId !== v.runId || !uuid(c.id) || !Number.isSafeInteger(c.version) || Number(c.version) < 1 ||
      typeof c.inputDigest !== "string" || !Array.isArray(c.dependencies) || !c.dependencies.every(s => typeof s === "string") ||
      !Array.isArray(c.citations) || !c.citations.every(citation) || (c.shape !== 1 && c.shape !== 2)) return false;
    // Every citation reference resolves inside the completion that recorded it.
    const ids = new Set(c.citations.map(item => (item as StudioCitation).id));
    const grounded = candidateBlock(ids);
    if (output === "Brief" && (c.shape !== 2 || !object(c.brief) || ![c.brief.audience, c.brief.question, c.brief.answer, c.brief.example].every(s => typeof s === "string") || !Array.isArray(c.brief.evidence) || !c.brief.evidence.every(grounded))) return false;
    if (output === "Post") {
      if (!Array.isArray(c.blocks) || !c.blocks.every(grounded) || typeof c.short !== "string") return false;
      if (c.shape === 2 ? !Array.isArray(c.shortBlocks) || c.shortBlocks.length === 0 || !c.shortBlocks.every(grounded) : c.shortBlocks !== undefined) return false;
      postIds = ids;
    }
    if (output === "Video") {
      if (typeof c.short !== "string" || decodeStoryboard("VeyraStoryboard/1\n" + JSON.stringify(c.storyboard)).kind !== "storyboard") return false;
      if (c.shape === 1) { if (c.shortBlocks !== undefined || c.sceneCitations !== undefined || c.shortCitationOwner !== undefined) return false; continue; }
      // Both copies the Post short copy, so those references resolve in the Post candidate.
      const owner = c.shortCitationOwner === "Post" ? postIds : c.shortCitationOwner === "Video" ? ids : null;
      if (owner === null || !Array.isArray(c.shortBlocks) || c.shortBlocks.length === 0 || !c.shortBlocks.every(candidateBlock(owner)) ||
        !Array.isArray(c.sceneCitations) || c.sceneCitations.length !== 5 || !c.sceneCitations.every(refList(ids))) return false;
      if (c.sceneGraphics !== undefined && (!Array.isArray(c.sceneGraphics) || c.sceneGraphics.length !== 5 || !c.sceneGraphics.every(g => g === null || sceneGraphic(g)))) return false;
    }
  }
  const names: Record<string, string> = {"post.txt": "text/plain", "short.txt": "text/plain", "video.mp4": "video/mp4", "captions.vtt": "text/vtt", "captions.srt": "application/x-subrip", "cover.png": "image/png", "README.txt": "text/plain"};
  return v.files.every(f => object(f) && typeof f.name === "string" && Object.hasOwn(names, f.name) && f.mime === names[f.name] &&
    f.href === `/api/topics/${encodeURIComponent(String(v.topicId))}/studio/runs/${encodeURIComponent(String(v.runId))}/files/${f.name}` +
      (RENDER_FILES.has(f.name) ? `?render=${encodeURIComponent(String(v.renderJobId))}` : "") &&
    (!RENDER_FILES.has(f.name) || uuid(v.renderJobId)) && Number.isSafeInteger(f.bytes) && Number(f.bytes) >= 0);
}

class Refused extends Error {}
async function request(url: string, body?: unknown): Promise<unknown> {
  const response = await fetch(url, {cache: "no-store", ...(body === undefined ? {} : {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)})});
  if (!response.ok) {
    if (response.status >= 500) throw Error("The action could not be confirmed. Review current selection or retry the identical action explicitly.");
    throw new Refused(response.status === 409 ? "The selection changed. Review current selection before trying again." : "The request was refused. Review current selection before trying again.");
  }
  const envelope: unknown = await response.json();
  if (!object(envelope) || envelope.ret !== 0) throw Error("Could not confirm the response. Review current selection.");
  return envelope.data;
}

type Head = {id: string; version: number; text: string; status: string};
type Snapshot = {id: string; claims: {id: string; text: string; citation: string}[]};
type Metadata = {heads: Partial<Record<OutputKind, Head | null>>; snapshot: Snapshot | null};

async function metadata(base: string, kinds: OutputKind[], topicId: string): Promise<Metadata> {
  const brief = await request(base + "/brief");
  if (!object(brief) || !Array.isArray(brief.history) || !Array.isArray(brief.verified)) throw Error("Could not confirm the current evidence snapshot.");
  const latest: unknown = brief.history[0]; let snapshot: Snapshot | null = null;
  if (latest !== undefined) {
    if (!object(latest) || typeof latest.needsReview !== "boolean" || !object(latest.snapshot) || !uuid(latest.snapshot.id) || latest.snapshot.topicId !== topicId || !Array.isArray(latest.snapshot.evidence)) throw Error("Invalid evidence snapshot.");
    const claims: Snapshot["claims"] = [];
    for (const e of latest.snapshot.evidence) {
      if (!object(e) || !uuid(e.claimId) || typeof e.text !== "string" || typeof e.value !== "string") throw Error("Invalid evidence reference.");
      if (brief.verified.some(c => object(c) && c.claimId === e.claimId)) claims.push({id: e.claimId, text: e.text, citation: e.value});
    }
    if (!latest.needsReview) snapshot = {id: latest.snapshot.id, claims};
  }
  const heads: Metadata["heads"] = {};
  await Promise.all(kinds.map(async kind => {
    const view = await request(`${base}/outputs/${kind}/revisions`);
    if (!object(view) || view.topicId !== topicId || view.kind !== kind || !Array.isArray(view.history)) throw Error("Could not confirm saved heads.");
    const h: unknown = view.history[0];
    if (h === undefined) { heads[kind] = null; return; }
    if (!object(h) || !object(h.revision) || !uuid(h.revision.id) || h.revision.topicId !== topicId || h.revision.kind !== kind || typeof h.revision.text !== "string" || !Number.isSafeInteger(h.revision.version) || typeof h.needsReview !== "boolean" ||
      !(h.editorial === undefined || (object(h.editorial) && ["In review", "Approved", "Changes requested"].includes(String(h.editorial.status))))) throw Error("Invalid saved head.");
    heads[kind] = {id: h.revision.id, version: Number(h.revision.version), text: h.revision.text, status: h.needsReview ? "Recheck evidence" : object(h.editorial) ? String(h.editorial.status) : "Draft"};
  }));
  return {heads, snapshot};
}

export function StudioReview({run, onRun, onBusyChange, onDirtyChange, readPreparation}: {
  run: RunView; onRun: (value: unknown) => void; onBusyChange: (busy: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void; readPreparation: (value: unknown) => StudioPrepare;
}) {
  const base = `/api/topics/${encodeURIComponent(run.topicId)}`;
  const studio = `${base}/studio`, route = `${studio}/runs/${encodeURIComponent(run.runId)}`;
  const kinds: OutputKind[] = run.format === "Both" ? ["Post", "Video"] : [run.format];
  const post = run.candidates.post?.output === "Post" ? run.candidates.post : null;
  const video = run.candidates.video?.output === "Video" ? run.candidates.video : null;
  const brief = run.candidates.brief?.output === "Brief" ? run.candidates.brief : null;
  const [selected, setSelected] = useState<OutputKind[]>(() => kinds.filter(k => k === "Post" ? post !== null : video !== null && !!run.renderJobId));
  const [data, setData] = useState<Metadata | null>(null);
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [correction, setCorrection] = useState<Correction | null>(null);
  // A run blocked for missing footage recovers through a style change first.
  const [target, setTarget] = useState<StudioChangeTarget>(() => run.nextAction?.kind === "change-style" ? "visuals" : run.format === "Post" ? "brief" : "narration");
  const [preview, setPreview] = useState<{value: StudioPrepare; version: number; requestId: string} | null>(null);
  const [pending, setPending] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [locked, setLocked] = useState(false), [uncertain, setUncertain] = useState<StudioAction | null>(null);
  const [cutChecked, setCutChecked] = useState(false), [cutReady, setCutReady] = useState(false);
  const [downloadSelection, setDownloadSelection] = useState<StudioPackageSelection>(run.format);
  // A citation id is only unique inside one candidate completion, so the open
  // selection names both the candidate version and the local id.
  const [openCitation, setOpenCitation] = useState<{ candidate: string; id: string } | null>(null);
  const [reload, setReload] = useState(0);
  const busy = useRef(false), mounted = useRef(false), generation = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null), consentHeading = useRef<HTMLHeadingElement>(null);
  const current = useRef(run); current.current = run;
  const identity = `${run.runId}:${run.version}`;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
  const dirty = text.length > 0 || (correction !== null && correctionChanged(correction));
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  useEffect(() => {
    const seq = ++generation.current; setData(null); setConfirmed([]); setPreview(null); setCutChecked(false); setCutReady(false);
    void metadata(base, kinds, run.topicId).then(value => { if (mounted.current && seq === generation.current) setData(value); })
      .catch(failure => { if (mounted.current && seq === generation.current) { setLocked(true); setError(failure instanceof Error ? failure.message : "Could not read review inputs."); } });
  }, [identity, reload]);
  useEffect(() => { if (preview) consentHeading.current?.focus(); }, [preview]);
  useEffect(() => {
    const head = data?.heads.Video;
    if (!head || !run.renderJobId || head.status !== "Approved") return;
    let active = true;
    void request(`${base}/outputs/Video/revisions/${head.id}/previews/${run.renderJobId}/review`).then(v => {
      if (active && object(v) && v.topicId === run.topicId && v.revisionId === head.id && v.jobId === run.renderJobId && v.canDecide === true && v.blockedBy === null && v.decision === null) setCutReady(true);
    }).catch(() => { if (active) setError("Could not check cut approval. Review current selection."); });
    return () => { active = false; };
  }, [data, identity]);

  function begin() {
    if (busy.current) return false;
    busy.current = true; setPending(true); onBusyChange(true); setError(""); setNotice(""); return true;
  }
  function end() { busy.current = false; if (mounted.current) { setPending(false); onBusyChange(false); } }
  function fail(failure: unknown) { if (mounted.current) setError(failure instanceof Error ? failure.message : "Could not confirm the action. Review current selection."); }
  async function action(body: StudioAction) {
    if (body.kind === "revise" && uncertain?.requestId !== body.requestId && (!preview || Date.parse(preview.value.expiresAt) <= Date.now())) {
      setError("Change preview expired. Preview the change again before confirming."); setPreview(null); return;
    }
    if (!begin()) return;
    const version = run.version;
    try {
      const value = await request(route + "/actions", body);
      if (!mounted.current || current.current.version !== version) return;
      onRun(value); setUncertain(null); setLocked(false); setPreview(null);
      setNotice(body.kind === "save" ? "Drafts saved. Approval is a separate action." : body.kind === "approve" ? "Scripts approved. Cut approval remains separate." : body.kind === "edit" ? body.part === "scene" ? "Correction saved. The scene is being recorded again." : body.part === "drawing" ? "Correction saved. The drawing is being made again." : "Correction saved." : "Change accepted; observing the run.");
      if (body.kind === "revise") setText("");
      if (body.kind === "edit") {
        setCorrection(null);
        // The receipt has no word hints; a fresh read checks the new words too.
        const latest = await request(studio + "/current").catch(() => null);
        if (latest !== null && mounted.current) onRun(latest);
      }
    } catch (failure) {
      if (!mounted.current) return;
      setLocked(true); if (!(failure instanceof Refused)) setUncertain(body); fail(failure);
    } finally { end(); }
  }
  async function refresh() {
    if (!begin()) return;
    try {
      const value = await request(studio + "/current");
      if (!mounted.current) return;
      onRun(value); setLocked(false); setPreview(null); setReload(n => n + 1); heading.current?.focus();
    } catch (failure) { fail(failure); } finally { end(); }
  }
  async function prepareChange() {
    if (!text.trim() || !begin()) return;
    const version = run.version;
    try {
      const value = readPreparation(await request(studio + "/prepare", {runId: run.runId, change: {text, targets: [target]}}));
      if (mounted.current && current.current.version === version) setPreview({value, version, requestId: crypto.randomUUID()});
    } catch (failure) { fail(failure); } finally { end(); }
  }
  const picked = kinds.filter(k => selected.includes(k));
  const selection = picked.length === 2 ? "Both" : picked[0];
  const headPost = data?.heads.Post, headVideo = data?.heads.Video;
  const snapshot = data?.snapshot;
  const disabled = pending || locked || uncertain !== null;
  const canSave = snapshot && picked.length > 0 && picked.every(k => k === "Post" ? post : video && run.renderJobId);
  const canApprove = picked.length > 0 && picked.every(k => data?.heads[k] && !["Changes requested", "Recheck evidence"].includes(data.heads[k]!.status));
  const file = (name: string) => run.files.find(f => f.name === name)?.href;
  const candidateKey = (candidate: { output: OutputKind | "Brief"; version: number }) => `${candidate.output}:${candidate.version}`;
  const shortCandidate = post ?? video;
  // A shape 1 candidate predates the assertion mappings: its copy stays readable
  // without inventing references it never recorded.
  const unmapped = "This candidate was saved before per-assertion citations were recorded, so its assertions show no source links. Prepare a revision to review each assertion's exact excerpt.";
  const shortBlocks = shortCandidate && shortCandidate.shape === 2 ? shortCandidate.shortBlocks : [];
  // Both mode copies the Post short copy, so its references resolve in that candidate.
  const shortOwner = shortCandidate === null ? null
    : shortCandidate.output === "Video" && shortCandidate.shape === 2 && shortCandidate.shortCitationOwner === "Post" ? post
    : shortCandidate;
  const openSource = openCitation === null ? null : [brief, post, video]
    .filter((candidate): candidate is StudioCandidate => candidate !== null && candidateKey(candidate) === openCitation.candidate)
    .flatMap(candidate => candidate.citations.filter(item => item.id === openCitation.id)
      .map(item => ({ candidate, citation: item })))[0] ?? null;
  function assertions(candidate: StudioCandidate, blocks: StudioBlock[]) {
    const key = candidateKey(candidate);
    return blocks.filter(b => b.kind === "factual").map((b, i) => <div key={i}><p>{b.text}</p>{b.citations.map(id => <button type="button" className="secondary" key={id} onClick={() => setOpenCitation({candidate: key, id})}>Show citation {id}</button>)}</div>);
  }
  // The script is written from the post, so corrections wait until both exist.
  const footage = run.footage ?? [];
  const correctable = run.status !== "stopped" && (run.format === "Post" || video !== null);
  const corrected = correction?.part === "paragraph" ? post : video;
  const orphaned = correction !== null && (!correctable || corrected?.id !== correction.candidateId || (correction.part === "drawing" && footage.includes(correction.index)));
  const size = (value: string) => Array.from(value).length;
  const controls = { disabled, frozen: uncertain?.kind === "edit", pending, onChange: setCorrection,
    onSave: (value: Correction) => void action({kind: "edit", requestId: crypto.randomUUID(), expectedVersion: run.version, ...correctionBody(value)}) };
  const correct = (part: "paragraph" | "scene", index: number, original: string, candidateId: string, limit: number, hint?: string) =>
    <StudioCorrection key={`${part}:${index}`} part={part} index={index} original={original} candidateId={candidateId} hint={hint} limit={limit} value={correction}
      {...controls} />;
  // Both saved forms hold at most 4,000 characters, and one spoken line at most 2,000.
  const postRoom = post ? 4000 - size(post.blocks.map(b => b.text).join("\n\n")) : 0;
  const scriptRoom = video ? 4000 - size("VeyraStoryboard/1\n" + JSON.stringify(video.storyboard)) : 0;
  const opening = (value: string) => { const words = value.split(/\s+/); return words.slice(0, 6).join(" ") + (words.length > 6 ? "…" : ""); };
  async function approveCut() {
    if (!headVideo || !run.renderJobId || !cutChecked || !cutReady || !begin()) return;
    try {
      const value = await request(`${base}/outputs/Video/revisions/${headVideo.id}/previews/${run.renderJobId}/review`, {status: "Approved"});
      if (!object(value) || value.topicId !== run.topicId || value.revisionId !== headVideo.id || value.jobId !== run.renderJobId || !object(value.decision) || value.decision.status !== "Approved" || value.canExport !== true || value.blockedBy !== null) throw Error("Could not confirm cut approval. Review current selection.");
      const next = await request(studio + "/current");
      if (mounted.current) { onRun(next); setCutChecked(false); setCutReady(false); setNotice("Cut approved. Download still rechecks current eligibility."); }
    } catch (failure) { if (mounted.current) setLocked(true); fail(failure); } finally { end(); }
  }
  const downloadEligible = run.eligibility[downloadSelection === "Post" ? "post" : downloadSelection === "Video" ? "video" : "both"];
  async function download() {
    if (!data || !downloadEligible.eligible || !begin()) return;
    try {
      const query = new URLSearchParams({selection: downloadSelection, expectedVersion: String(run.version)});
      if (downloadSelection !== "Video") { if (!headPost) throw Error("Review the saved Post first."); query.set("postRevisionId", headPost.id); }
      if (downloadSelection !== "Post") { if (!headVideo || !run.renderJobId) throw Error("Review the saved Video first."); query.set("videoRevisionId", headVideo.id); query.set("jobId", run.renderJobId); }
      const response = await fetch(route + "/package?" + query, {cache: "no-store"});
      if (!response.ok) throw Error("Download blocked: the selection changed. Review current selection.");
      if (response.headers.get("Content-Type")?.split(";")[0] !== "application/zip" || response.headers.get("Content-Disposition") !== 'attachment; filename="veyra-reviewed.zip"') throw Error("Could not confirm the private archive. Review current selection.");
      const blob = await response.blob();
      if (!mounted.current) return;
      const url = URL.createObjectURL(blob);
      try { const a = document.createElement("a"); a.href = url; a.download = "veyra-reviewed.zip"; a.click(); }
      finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
    } catch (failure) { if (mounted.current) setLocked(true); fail(failure); } finally { end(); }
  }

  return <section className="studio-review" aria-label="Private studio review" aria-busy={pending}>
    <h2 tabIndex={-1} ref={heading}>Private review</h2>
    <p>Review candidates before saving. Nothing is published or verified automatically.</p>
    {error && <div role="alert"><p>{error}</p><button className="secondary" type="button" disabled={pending} onClick={() => void refresh()}>Review current selection</button></div>}
    {uncertain && <p>The action may already have succeeded. <button type="button" disabled={pending} onClick={() => void action(uncertain)}>Retry identical action</button></p>}
    <p role="status" aria-live="polite">{notice}</p>
    {correction && orphaned && <UnsavedCorrection value={correction} pending={pending} onDiscard={() => setCorrection(null)} />}
    <fieldset disabled={pending}><legend>Independent output selection</legend>{kinds.map(kind => <label key={kind}><input type="checkbox" aria-label={`Select ${kind} output`} checked={selected.includes(kind)} onChange={e => setSelected(s => e.target.checked ? [...s, kind] : s.filter(k => k !== kind))}/>{kind}</label>)}</fieldset>
    <div className="review-artifacts">
      {kinds.includes("Post") && <section aria-label="Post candidate"><h3>Standalone Post</h3>{post ? <>
        <pre aria-label="Standalone post">{post.blocks.map(b => b.text).join("\n\n")}</pre>
        <details><summary>Assertions and sources</summary>{assertions(post, post.blocks)}</details>
        {correctable && <details><summary>Correct the wording</summary><div className="corrections">{post.blocks.map((b, i) => correct("paragraph", i, b.text, post.id, size(b.text) + postRoom, opening(b.text)))}</div></details>}
      </> : <p>Post is incomplete: {run.reason ?? "Waiting for writing"}. Next: {run.nextAction?.label ?? "Recheck progress"}.</p>}</section>}
      {kinds.includes("Video") && <section aria-label="Video candidate"><h3>Video</h3>
        {file("cover.png") && <img key={file("cover.png")} src={file("cover.png")} alt="Candidate cover" />}
        {file("video.mp4") ? <><video key={file("video.mp4")} aria-label="Candidate video" src={file("video.mp4")} poster={file("cover.png")} controls playsInline preload="metadata" />
          <p>The video has burned-in captions. No second visible caption overlay is added.</p></> : <p>Video is incomplete: {run.reason ?? "Waiting for the render"}. Next: {run.nextAction?.label ?? "Recheck progress"}. Post review remains available.</p>}
        {video && <details><summary>Five scene script</summary>{video.storyboard.scenes.map((s, i) => <div key={i}>
          <h4>Scene {i + 1} · {storyboardSceneName(i)}</h4><p>{s.line}</p>
          {video.shape === 2 && !footage.includes(i) && video.sceneGraphics?.[i] && <p>On screen: {onScreen(video.sceneGraphics[i])}</p>}
          {video.shape === 2 && correctable && correct("scene", i, s.line, video.id, Math.min(2000, size(s.line) + scriptRoom))}
          {video.shape === 2 && correctable && video.storyboard.style !== "Documentary" && !footage.includes(i) &&
            <StudioDrawingCorrection key={`drawing:${i}`} index={i} drawing={video.sceneGraphics?.[i] ?? null} candidateId={video.id} value={correction} {...controls} />}
          {video.shape === 2 && (video.sceneCitations[i] ?? []).map(id => <button type="button" className="secondary" key={id} onClick={() => setOpenCitation({candidate: candidateKey(video), id})}>Show citation {id}</button>)}
        </div>)}</details>}
        {video?.shape === 1 && <p>{unmapped}</p>}
      </section>}
    </div>
    {shortCandidate && <section aria-label="Short copy"><h3>Short copy · shared once</h3><pre>{shortCandidate.short}</pre>
      {shortCandidate.shape === 1 && <p>{unmapped}</p>}
      {shortBlocks.length > 0 && <details><summary>Short copy assertions and sources</summary>{shortBlocks.filter(b => b.kind === "factual").map((b, i) => <div key={i}>
        <p>Short copy assertion {i + 1}</p>
        {shortOwner && b.citations.map(id => <button type="button" className="secondary" key={id} onClick={() => setOpenCitation({candidate: candidateKey(shortOwner), id})}>Show citation {id}</button>)}
      </div>)}</details>}
    </section>}
    {brief && <details><summary>Draft brief and assertions</summary><p>{brief.brief.audience}</p><p>{brief.brief.question}</p><p>{brief.brief.answer}</p><p>{brief.brief.example}</p>{assertions(brief, brief.brief.evidence)}</details>}
    {openCitation && openSource && <section aria-label={`Citation ${openCitation.id}`}><h3>Exact cited excerpt</h3>
      <p>{openSource.candidate.output} candidate version {openSource.candidate.version}</p>
      <div><strong>{openSource.citation.title}</strong><p>{openSource.citation.citation}</p><blockquote>{openSource.citation.quote}</blockquote></div>
    </section>}
    <section aria-label="Request a change"><h3>Request a change</h3>
      <label>Change request<textarea value={text} maxLength={2000} disabled={pending} onChange={e => {setText(e.target.value); setPreview(null);}} /></label>
      <label>Change target<select value={target} disabled={pending} onChange={e => {setTarget(e.target.value as StudioChangeTarget); setPreview(null);}}><option value="brief">Shared fact (all dependent outputs)</option>{kinds.includes("Video") && <option value="narration">One scene's narration pace</option>}{kinds.includes("Video") && <option value="visuals">Video style (all scenes)</option>}</select></label>
      <p>For example: “Slow down scene three”, “Change the shared fact to …” or “Change the style to Simple”. Ambiguous requests need clarification.</p>
      {run.nextAction?.kind === "change-style" && <p>No qualifying approved footage was found. Offer a style change: choose Video style and write “Change the style to Simple” (or Color). Nothing switches silently.</p>}
      <button className="secondary" type="button" disabled={disabled || !text.trim()} onClick={() => void prepareChange()}>Preview change</button>
      {preview && <section aria-label="Change consent"><h4 ref={consentHeading} tabIndex={-1}>Affected outputs and scenes</h4>
        <p>Destination: {preview.value.provider ? `${preview.value.provider.provider} · ${preview.value.provider.modelId}` : "Not configured"}</p>
        <p>Topic: {preview.value.topic.title} · {preview.value.topic.format} {preview.value.topic.style}</p>
        <p>Voice: {preview.value.preferences.voice} · Speed: {preview.value.preferences.speed ?? 100}% · Style: {preview.value.preferences.style ?? preview.value.topic.style ?? "Not applicable"}</p>
        <p>Change scope: {preview.value.disclosure.changeScope}</p>
        <p>Inputs: {preview.value.disclosure.inputs.join(", ")}. Change instructions: {preview.value.change?.change.text}</p>
        <p>Budget: at most {preview.value.limits.completions} completions, {preview.value.limits.responseChars} characters per response. Consent lasts {preview.value.limits.consentSeconds / 60} minutes. Expires {preview.value.expiresAt}.</p>
        {preview.value.change?.affected.map(a => <p key={a.output}>{a.output}: {a.reason} ({a.stages.join(", ")})</p>)}
        {preview.value.prompts.map(p => <pre key={p.number}>{p.number}. {p.stage}: {p.template}</pre>)}
        {preview.value.excerpts.map(e => <div key={e.id}><strong>{e.title}</strong><p>{e.citation}</p><pre>{e.text}</pre></div>)}
        {preview.value.blockers.map(b => <p key={b.code}>{b.message}</p>)}
        <button className="primary" type="button" disabled={disabled || !preview.value.provider || !preview.value.change || preview.value.blockers.some(b => b.code === "clarification" || b.code === "setup-required") || Date.parse(preview.value.expiresAt) <= Date.now()} onClick={() => void action({kind: "revise", requestId: preview.requestId, expectedVersion: preview.version, token: preview.value.token, change: preview.value.change!.change})}>Confirm change</button>
      </section>}
    </section>
    <section aria-label="Save reviewed drafts"><h3>Confirm evidence, then save drafts</h3>
      <p>Only already verified claims in the current confirmed snapshot can be confirmed here. To verify claims or confirm the brief, use Research and Brief in Edit details.</p>
      {!data && <p>Checking current snapshots and saved heads…</p>}
      {data && !snapshot && <p>No current eligible snapshot. Review evidence and confirm the brief before saving.</p>}
      {snapshot?.claims.map(c => <label key={c.id}><input type="checkbox" disabled={pending} aria-label={`Confirm claim: ${c.text}`} checked={confirmed.includes(c.id)} onChange={e => setConfirmed(s => e.target.checked ? [...s, c.id] : s.filter(id => id !== c.id))}/>{c.text} · {c.citation}</label>)}
      <button className="primary" type="button" disabled={disabled || !canSave} onClick={() => snapshot && void action({kind: "save", requestId: crypto.randomUUID(), expectedVersion: run.version, snapshotId: snapshot.id, confirmedClaimIds: confirmed, outputs: picked.map(output => ({output, candidateVersion: output === "Post" ? post!.version : video!.version, expectedHeadId: data?.heads[output]?.id ?? null})), jobId: picked.includes("Video") ? run.renderJobId ?? null : null})}>Save selected drafts</button>
    </section>
    <section aria-label="Final approval"><h3>Approve precise saved heads</h3>
      {kinds.map(k => data?.heads[k] && <div key={k}><p>Saved {k} revision {data.heads[k]!.version}</p><p>{data.heads[k]!.id} · {data.heads[k]!.status}</p><details><summary>Review saved {k} text</summary><pre>{data.heads[k]!.text}</pre></details></div>)}
      <button className="primary" type="button" disabled={disabled || !canApprove || !selection} onClick={() => selection && void action({kind: "approve", requestId: crypto.randomUUID(), expectedVersion: run.version, ...(selection === "Post" ? {selection, postRevisionId: headPost!.id} : selection === "Video" ? {selection, videoRevisionId: headVideo!.id, jobId: null} : {selection, postRevisionId: headPost!.id, videoRevisionId: headVideo!.id, jobId: null})})}>Approve selected scripts</button>
      {kinds.includes("Video") && <><p>Script approval does not approve the cut. Review playback separately.</p><label><input type="checkbox" checked={cutChecked} disabled={pending || !cutReady} onChange={e => setCutChecked(e.target.checked)}/>I reviewed the cut separately</label><button className="primary" type="button" disabled={disabled || !cutReady || !cutChecked} onClick={() => void approveCut()}>Approve reviewed cut</button></>}
    </section>
    <section aria-label="Download approved outputs"><h3>Download privately</h3>
      <label>Download selection<select value={downloadSelection} disabled={pending} onChange={e => setDownloadSelection(e.target.value as StudioPackageSelection)}>{kinds.map(k => <option key={k}>{k}</option>)}{run.format === "Both" && <option>Both</option>}</select></label>
      {!downloadEligible.eligible && <p>Not eligible: {downloadEligible.blockedBy}. Review and approve the selected output. An approved Post can be downloaded independently.</p>}
      <button className="primary" type="button" disabled={disabled || !data || !downloadEligible.eligible} onClick={() => void download()}>Download approved ZIP</button>
    </section>
  </section>;
}
