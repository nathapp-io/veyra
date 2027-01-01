"use client";

import { dayLabel } from "./social/dates";
import { useEffect, useRef, useState } from "react";
import { StudioReview, validReviewArtifacts } from "./studio-review";
import { StudioExample, StudioWords, validExample, validWords } from "./studio-example";
import type { Result, RunView, StudioBlocker, StudioExampleAction, StudioPreferences, StudioPrepare, StudioStart, Topic, TopicInput } from "@veyra/contracts";

const preferenceKey = "veyra.studio.preferences.v1";
const statuses = ["queued", "running", "blocked", "stopped", "failed", "review", "approved"];

/** Only non-secret, allowlisted preferences ever enter browser storage. */
function localPreferences(): Partial<StudioPreferences> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(preferenceKey) ?? "{}");
    if (!value || typeof value !== "object") return {};
    const prefs = value as Record<string, unknown>;
    return {
      ...(prefs.voice === "Puck" || prefs.voice === "River" || prefs.voice === "Cedar" || prefs.voice === "A3" || prefs.voice === "C3" || prefs.voice === "D" || prefs.voice === "Heart" ? { voice: prefs.voice } : {}),
      ...(typeof prefs.speed === "number" && Number.isInteger(prefs.speed) && prefs.speed >= 75 && prefs.speed <= 125 ? { speed: prefs.speed } : {}),
    };
  } catch { return {}; } // Disabled storage must not prevent the written workflow.
}

async function json(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, { cache: "no-store", ...init });
  if (response.status === 404 && !init?.method) return null;
  if (!response.ok) throw Error(response.status === 409 ? "State changed or consent expired. Recheck the run and preview again." : "Could not reach the studio. Recheck before trying again.");
  const body: Result<unknown> = await response.json();
  if (body.ret !== 0) throw Error("Invalid studio response. Recheck the run.");
  return body.data;
}
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function runView(value: unknown, topicId?: string): RunView {
  if (!record(value) || typeof value.topicId !== "string" || (topicId && value.topicId !== topicId) || typeof value.runId !== "string" ||
    !Number.isSafeInteger(value.version) || Number(value.version) < 1 || !statuses.includes(String(value.status)) ||
    !["Post", "Video", "Both"].includes(String(value.format)) || !Array.isArray(value.stages) ||
    !validReviewArtifacts(value) || !validExample(value.example) || !(value.automatic === undefined || (record(value.automatic) && Number.isFinite(Date.parse(String(value.automatic.confirmedAt))))) || !validWords(value.words) ||
    !value.stages.every(s => record(s) && typeof s.label === "string" && typeof s.state === "string" && Number.isSafeInteger(s.completed) && Number.isSafeInteger(s.total)) ||
    !(value.reason === null || typeof value.reason === "string") || !record(value.usage) || typeof value.usage.completions !== "number" || typeof value.usage.remaining !== "number" ||
    !(value.nextAction === null || (record(value.nextAction) && typeof value.nextAction.label === "string")) ||
    !(value.worker === null || (record(value.worker) && typeof value.worker.online === "boolean" && (value.worker.lastHeartbeatAt === null || typeof value.worker.lastHeartbeatAt === "string")))) throw Error("Invalid run response. Recheck the run.");
  return value as unknown as RunView;
}
function preparation(value: unknown): StudioPrepare {
  if (!record(value) || typeof value.token !== "string" || typeof value.expiresAt !== "string" || !record(value.topic) ||
    typeof value.topic.title !== "string" || !record(value.preferences) || !Array.isArray(value.prompts) || !Array.isArray(value.excerpts) ||
    !value.prompts.every(p => record(p) && Number.isSafeInteger(p.number) && typeof p.stage === "string" && typeof p.template === "string") ||
    !value.excerpts.every(e => record(e) && [e.id, e.title, e.citation, e.text].every(s => typeof s === "string")) ||
    !["Post", "Video", "Both"].includes(String(value.topic.format)) ||
    !(value.topic.style === undefined || ["Color", "Simple", "Documentary"].includes(String(value.topic.style))) ||
    typeof value.preferences.voice !== "string" ||
    !(value.brand === undefined || (record(value.brand) && [value.brand.name, value.brand.voice, value.brand.readers, value.brand.avoidTopics].every(s => typeof s === "string") && Number.isSafeInteger(value.brand.revision) &&
      [value.brand.examples, value.brand.avoidWords].every(list => Array.isArray(list) && list.every(s => typeof s === "string")))) ||
    !(value.turnedDown === undefined || (Array.isArray(value.turnedDown) && value.turnedDown.every(s => typeof s === "string"))) ||
    !(value.preferences.speed === undefined || (Number.isInteger(value.preferences.speed) && Number(value.preferences.speed) >= 75 && Number(value.preferences.speed) <= 125)) ||
    !Array.isArray(value.blockers) || !value.blockers.every(b => record(b) && typeof b.code === "string" && typeof b.message === "string") ||
    !record(value.limits) || ![value.limits.completions, value.limits.responseChars, value.limits.consentSeconds].every(n => typeof n === "number" && Number.isFinite(n)) ||
    !record(value.disclosure) || !Array.isArray(value.disclosure.inputs) || !value.disclosure.inputs.every(s => typeof s === "string") || typeof value.disclosure.changeScope !== "string" ||
    !(value.change === null || (record(value.change) && record(value.change.change) && typeof value.change.change.text === "string" &&
      Array.isArray(value.change.change.targets) && value.change.change.targets.length > 0 && value.change.change.targets.every(t => ["brief", "post", "short", "storyboard", "narration", "visuals", "cover"].includes(String(t))) && Array.isArray(value.change.affected) && value.change.affected.every(a => record(a) && typeof a.output === "string" && typeof a.reason === "string" && Array.isArray(a.stages) && a.stages.every(s => typeof s === "string")))) ||
    !Number.isFinite(Date.parse(value.expiresAt)) ||
    !(value.provider === null || (record(value.provider) && typeof value.provider.provider === "string" && typeof value.provider.modelId === "string"))) throw Error("Invalid preparation. Preview again.");
  return value as unknown as StudioPrepare;
}

/**
 * The label the server chose for a blocker's next action. Older responses may
 * omit it, so only a non-empty string is used; the browser still performs the
 * evidence step itself and never infers success from the label.
 */
function nextActionLabel(blocker: StudioBlocker): string | null {
  const action: unknown = blocker.nextAction;
  return record(action) && typeof action.label === "string" && action.label.trim() !== "" ? action.label : null;
}

export function StudioRun({ topic, input, prepareOnOpen = false, onStarted, onCancel, editDetails, onDirtyChange, onResearch, onSaveNewTopic, onRunChange, onRunUnread, hideEmpty = false, emptyAction = "generate" }: {
  topic?: Topic;
  input?: TopicInput;
  prepareOnOpen?: boolean;
  onStarted?: (run: RunView) => void;
  onCancel?: () => void;
  editDetails?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** Open the current page's Research section for the saved topic. */
  onResearch?: () => void;
  /**
   * Save the previewed topic once and open its Research section. Rejects with
   * the message the preview shows when the save fails.
   */
  onSaveNewTopic?: (input: TopicInput) => Promise<void>;
  /** Report each run the server returns, so the page can label its action. */
  onRunChange?: (run: RunView | null) => void;
  /** The current run could not be read. Rechecking reports through onRunChange. */
  onRunUnread?: () => void;
  /**
   * The Overview shows the guided run panel only when a run exists or reading
   * it failed, so an empty panel renders nothing at all.
   */
  hideEmpty?: boolean;
  /**
   * With no run and no preview the panel offers Generate draft, except in
   * Social Studio's video production window, which keeps its preview request.
   */
  emptyAction?: "generate" | "preview";
}) {
  const base = topic ? `/api/topics/${encodeURIComponent(topic.id)}/studio` : "/api/studio";
  const [run, setRun] = useState<RunView | null>(null);
  const [loaded, setLoaded] = useState(!topic);
  const [preview, setPreview] = useState<StudioPrepare | null>(null);
  const [setup, setSetup] = useState(false);
  const [preferencesDirty, setPreferencesDirty] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const resumeButton = useRef<HTMLButtonElement>(null);
  const focusResume = useRef(false);
  const [error, setError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [pending, setPending] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [preferences, setPreferences] = useState<Partial<StudioPreferences>>({});
  const mounted = useRef(false);
  const busy = useRef(false);
  const epoch = useRef(0);
  const initial = useRef(false);
  const submission = useRef<StudioStart | null>(null);
  const resumeVersion = useRef<number | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const decided = useRef<StudioExampleAction | null>(null);
  const progress = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mounted.current = true;
    setPreferences(localPreferences());
    return () => { mounted.current = false; epoch.current++; };
  }, []);

  async function current() {
    const generation = ++epoch.current;
    try {
      const value = await json(base + "/current");
      if (!mounted.current || generation !== epoch.current) return;
      const observed = value === null ? null : runView(value, topic?.id);
      setRun(observed);
      onRunChange?.(observed);
      setLoaded(true);
      setClock(Date.now());
      setError("");
    } catch (failure) {
      if (mounted.current && generation === epoch.current) {
        setError(failure instanceof Error ? failure.message : "Could not read the run.");
        onRunUnread?.();
      }
    } finally {
      if (mounted.current && generation === epoch.current) setClock(Date.now());
    }
  }

  async function prepare(resume?: RunView, prefs = preferences) {
    if (busy.current) return;
    busy.current = true; epoch.current++;
    setPending(true); setError(""); setSaveError(""); setSetup(false);
    try {
      const value = preparation(await json(base + "/prepare", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(input ? { topic: input } : {}), ...(resume ? { runId: resume.runId } : { preferences: prefs }) }),
      }));
      if (!mounted.current) return;
      submission.current = { token: value.token, consent: true, requestId: crypto.randomUUID() };
      resumeVersion.current = resume?.version ?? null;
      setPreferences({voice: value.preferences.voice, speed: value.preferences.speed ?? 100});
      setPreferencesDirty(false); setAttempted(false);
      setPreview(value);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : "Could not prepare the run.");
    } finally { busy.current = false; if (mounted.current) setPending(false); }
  }

  useEffect(() => { if (topic) void current(); }, [base]);
  useEffect(() => {
    if (!loaded || initial.current || !prepareOnOpen) return;
    initial.current = true;
    if (!run) void prepare(undefined, localPreferences());
  }, [loaded, prepareOnOpen, run]);
  // Recursive polling never overlaps reads. Unmount only stops observation,
  // not the durable API run; there is deliberately no stop in cleanup.
  useEffect(() => {
    if (!topic || !run || preview || pending || !["queued", "running", "blocked"].includes(run.status)) return;
    const timer = window.setTimeout(() => { void current(); }, 3000);
    return () => window.clearTimeout(timer);
  }, [base, run, preview, pending, clock]);
  useEffect(() => { if (preview) heading.current?.focus(); }, [preview]);
  useEffect(() => {
    if (run?.status === "stopped" && !pending && focusResume.current) {
      resumeButton.current?.focus();
      focusResume.current = false;
    }
  }, [run, pending]);

  async function confirm() {
    const consent = submission.current;
    if (!consent || !preview || preferencesDirty || busy.current || Date.parse(preview.expiresAt) <= Date.now()) return;
    busy.current = true; epoch.current++;
    setPending(true); setError(""); setAttempted(true);
    try {
      const resuming = resumeVersion.current !== null;
      const result = runView(await json(resuming ? `${base}/runs/${encodeURIComponent(run!.runId)}/actions` : base + "/runs", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(resuming ? { kind: "resume", token: consent.token, requestId: consent.requestId, expectedVersion: resumeVersion.current } : consent),
      }), topic?.id);
      if (!mounted.current) return;
      setRun(result); setPreview(null); submission.current = null;
      onRunChange?.(result);
      onStarted?.(result);
    } catch (failure) {
      // Keep the identical requestId/token for a lost-response retry. Never
      // infer running or create a second topic from an uncertain response.
      if (mounted.current) setError(failure instanceof Error ? failure.message : "Could not confirm the run.");
    } finally { busy.current = false; if (mounted.current) setPending(false); }
  }

  /**
   * Lead the creator from an evidence blocker to the Research section. A
   * saved topic navigates in place, or opens its own page from Social Studio.
   * An unsaved preview saves its displayed topic once, then the page closes
   * the dialog and opens Research for the returned topic.
   */
  async function leadToEvidence() {
    const shown = preview;
    if (!shown || busy.current) return;
    if (!topic) {
      if (!onSaveNewTopic) return;
      busy.current = true;
      setPending(true);
      setSaveError("");
      try {
        await onSaveNewTopic({
          title: shown.topic.title,
          format: shown.topic.format,
          ...(shown.topic.format === "Post" || shown.topic.style === undefined ? {} : { style: shown.topic.style }),
        });
      } catch (failure) {
        if (mounted.current) setSaveError(failure instanceof Error && failure.message ? failure.message : "Could not save this topic. Check the API and try again.");
      } finally {
        busy.current = false;
        if (mounted.current) setPending(false);
      }
      return;
    }
    if (onResearch) { onResearch(); return; }
    window.open("/?topic=" + encodeURIComponent(topic.id) + "&section=research", "_blank", "noopener");
  }

  async function stop() {
    if (!run || busy.current) return;
    busy.current = true; epoch.current++;
    setPending(true); setError("");
    try {
      const result = runView(await json(`${base}/runs/${encodeURIComponent(run.runId)}/actions`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "stop", requestId: crypto.randomUUID(), expectedVersion: run.version }),
      }), topic?.id);
      if (mounted.current) { focusResume.current = true; setRun(result); onRunChange?.(result); }
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : "Could not stop. Recheck the run.");
    } finally { busy.current = false; if (mounted.current) setPending(false); }
  }

  async function decide(decision: StudioExampleAction["decision"], text: { wish?: string; answer?: string; fix?: string } = {}) {
    if (!run?.example || busy.current) return;
    busy.current = true; epoch.current++;
    setPending(true); setError("");
    // A lost response is retried with the identical submission, so it is decided once.
    const last = decided.current;
    const action: StudioExampleAction = last && last.candidateId === run.example.candidateId && last.decision === decision && last.wish === text.wish && last.answer === text.answer && last.fix === text.fix && last.expectedVersion === run.version ? last :
      { kind: "example", requestId: crypto.randomUUID(), expectedVersion: run.version, candidateId: run.example.candidateId, decision, ...text } as StudioExampleAction;
    decided.current = action;
    try {
      const result = runView(await json(`${base}/runs/${encodeURIComponent(run.runId)}/actions`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action),
      }), topic?.id);
      // The buttons disappear with the decision, so focus moves to the progress they started.
      if (mounted.current) { setRun(result); onRunChange?.(result); progress.current?.focus(); }
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : "Could not send the decision. Recheck the run.");
    } finally { busy.current = false; if (mounted.current) setPending(false); }
  }

  // The Overview keeps this panel out of the way until there is something to
  // show: a run exists, reading it failed, or the creator asked for a preview.
  if (hideEmpty && !run && !preview && error === "") return null;
  const worker = run?.worker;
  const online = worker?.online && worker.lastHeartbeatAt !== null && clock - Date.parse(worker.lastHeartbeatAt) < 45000;
  const stage = run?.stages.find(s => s.state === "running") ?? run?.stages.find(s => s.state === "blocked" || s.state === "failed" || s.state === "pending");
  const previewExpired = preview !== null && Date.parse(preview.expiresAt) <= Date.now();
  return <section className="studio-run studio-files" aria-label="Guided studio" aria-busy={pending}>
    <h2>Create a private draft</h2>
    <p>{topic?.format ?? input?.format}{(topic?.style ?? input?.style) ? ` · ${topic?.style ?? input?.style}` : ""} · Nothing publishes automatically.</p>
    {editDetails && <button type="button" className="secondary" onClick={editDetails}>Edit details</button>}
    {!loaded && <p>Checking current run…</p>}
    {loaded && !run && !preview && <p>No active draft run.</p>}
    {error && <div role="alert"><p>{error}</p>
      {attempted && preview && <p>Confirmation may already have succeeded. Retry the same confirmation before changing inputs.</p>}
      <button type="button" className="secondary" disabled={pending} onClick={() => attempted && preview ? void confirm() : topic ? void current() : void prepare()}>
        {attempted && preview ? "Retry confirmation" : topic ? "Recheck run" : "Preview again"}
      </button></div>}
    {run && <>
      <p className="run-id">Run {run.runId}</p>
      {run.automatic && <p>Prepared by Veyra, as you agreed on {dayLabel(run.automatic.confirmedAt)}.</p>}
      <div ref={progress} tabIndex={-1} role="status" aria-live="polite" aria-atomic="true">
        <strong>{run.status}</strong>
        {run.reason && <p>{run.reason}</p>}
        {stage && <p>{stage.label} · {stage.completed} / {stage.total}</p>}
        {run.nextAction && <p>Next: {run.nextAction.label}</p>}
      </div>
      {run.example && !preview && <StudioExample example={run.example} format={run.format} remaining={run.usage.remaining} pending={pending} onDecide={(decision, text) => void decide(decision, text)} />}
      <p>{run.usage.completions} completions used · {run.usage.remaining} remaining</p>
      {run.format !== "Post" && worker && <section aria-label="Local worker">
        <h3>Local worker</h3><p>{online ? "Online" : "Offline · Waiting for local worker"}</p>
        <p>Last heartbeat: {worker.lastHeartbeatAt ? <time dateTime={worker.lastHeartbeatAt}>{worker.lastHeartbeatAt}</time> : "Never received"}</p>
        <p>Voice, aligner, graphics and FFmpeg readiness is checked by the API before dispatch.</p>
      </section>}
      {!preview && <div className="outputs-actions">
        {["queued", "running", "blocked"].includes(run.status) && <button type="button" className="secondary" disabled={pending} onClick={() => void stop()}>Stop</button>}
        {["stopped", "blocked", "failed"].includes(run.status) && !run.example && <button ref={resumeButton} type="button" className="primary" disabled={pending} onClick={() => void prepare(run)}>Resume</button>}
        <button type="button" className="secondary" disabled={pending} onClick={() => void current()}>Recheck progress</button>
      </div>}
    </>}
    {run && (run.candidates.post || run.candidates.video || run.status === "review" || run.status === "approved") && <div hidden={preview !== null}>
      {run.words && <StudioWords words={run.words} />}
      <StudioReview key={run.runId} run={run}
        onRun={value => { const next = runView(value, run.topicId); if (next.runId !== run.runId) throw Error("Run changed. Recheck before reviewing."); epoch.current++; if (next.version >= run.version) { setRun(next); onRunChange?.(next); } }}
        onBusyChange={value => { busy.current = value; if (value) epoch.current++; setPending(value); }}
        onDirtyChange={onDirtyChange} readPreparation={preparation} />
    </div>}
    {preview && <section aria-label="Run consent" className="run-consent">
      <h3 ref={heading} tabIndex={-1}>Review before sending</h3>
      <p>Destination: {preview.provider ? `${preview.provider.provider} · ${preview.provider.modelId}` : "No configured AI destination"}</p>
      <p>Topic: {preview.topic.title} · {preview.topic.format} {preview.topic.style}</p>
      <p>Voice: {preview.preferences.voice} · Speed: {preview.preferences.speed ?? 100}%</p>
      {resumeVersion.current === null && <div>
        <label>Local voice preference <select disabled={pending || attempted} value={preferences.voice ?? "Puck"} onChange={e => {
          const next = {voice: e.target.value as StudioPreferences["voice"], speed: preferences.speed ?? 100};
          setPreferences(next); setPreferencesDirty(true);
          try { localStorage.setItem(preferenceKey, JSON.stringify(next)); } catch { setError("Could not save preferences locally. This preview can still use them."); }
        }}>{["Puck", "River", "Cedar", "A3", "C3", "D", "Heart"].map(voice => <option key={voice}>{voice}</option>)}</select></label>
        {preferencesDirty && <button type="button" className="secondary" disabled={pending} onClick={() => void prepare()}>Update preview</button>}
      </div>}
      <p>Allowed inputs: {preview.disclosure.inputs.join(", ")}</p>
      <p>Budget: at most {preview.limits.completions} completions including retries; {preview.limits.responseChars} characters per response. Provider charges may apply. Consent lasts {preview.limits.consentSeconds / 60} minutes.</p>
      <p>Change scope: {preview.disclosure.changeScope}. {resumeVersion.current === null ? "Create private candidates; saved revisions remain unchanged." : "Resume this run using the displayed current inputs."}</p>
      {preview.change && <section aria-label="Change being sent">
        <p>Change instructions: {preview.change.change.text}</p>
        <p>Change targets: {preview.change.change.targets.join(", ")}</p>
        {preview.change.affected.map(item => <p key={item.output}>{item.output}: {item.reason} ({item.stages.join(", ")})</p>)}
      </section>}
      {preview.turnedDown && preview.turnedDown.length > 0 && <p>Examples you turned down before. They are sent, so that this draft leaves them out: {preview.turnedDown.join("; ")}</p>}
      {preview.brand && <section aria-label="Brand being sent">
        <h4>Brand: {preview.brand.name}, version {preview.brand.revision}</h4>
        <p>Sent with the brief, post and script requests. This run keeps this version.</p>
        {preview.brand.voice && <p><strong>Voice:</strong> {preview.brand.voice}</p>}
        {preview.brand.readers && <p><strong>Readers:</strong> {preview.brand.readers}</p>}
        {preview.brand.examples.length > 0 && <><p><strong>Example posts, for style only:</strong></p><ul>{preview.brand.examples.map((text, i) => <li key={i}>{text}</li>)}</ul></>}
        {preview.brand.avoidWords.length > 0 && <p><strong>Words to avoid:</strong> {preview.brand.avoidWords.join(", ")}</p>}
        {preview.brand.avoidTopics && <p><strong>Topics to avoid:</strong> {preview.brand.avoidTopics}</p>}
      </section>}
      <h4>Numbered prompt templates</h4>
      {preview.prompts.map(prompt => <div key={prompt.number}><strong>{prompt.number}. {prompt.stage}</strong><pre>{prompt.template}</pre></div>)}
      <h4>Source excerpts (untrusted data)</h4>
      {preview.excerpts.length === 0 && <p>No source excerpts selected.</p>}
      {preview.excerpts.map(excerpt => <div key={excerpt.id}><strong>{excerpt.title}</strong><p>{excerpt.citation}</p><pre>{excerpt.text}</pre></div>)}
      {preview.blockers.map(blocker => <div key={blocker.code}>
        <p>{blocker.message}</p>
        {blocker.code === "evidence" && <button type="button" className="primary" disabled={pending}
          onClick={() => void leadToEvidence()}>
          {topic ? nextActionLabel(blocker) ?? "Add a source" : "Save topic and add a source"}
        </button>}
      </div>)}
      {saveError && <p role="alert">{saveError}</p>}
      {preview.provider === null && <button type="button" className="primary" onClick={() => setSetup(true)}>Set up AI</button>}
      {setup && <div><p>On the API host, configure VEYRA_AI_PAIRS and the provider credentials in the server environment. Never enter secrets in this browser.</p>
        <button type="button" className="secondary" disabled={pending} onClick={() => void prepare(run ?? undefined)}>Recheck AI</button></div>}
      {previewExpired && <p>Preview expired. Prepare again before confirming.</p>}
      <div className="outputs-actions">
        <button type="button" className="secondary" disabled={pending} onClick={() => { setPreview(null); submission.current = null; onCancel?.(); }}>Cancel preview</button>
        {preview.provider && <button type="button" className="primary" disabled={pending || previewExpired || preferencesDirty || preview.blockers.some(b => b.code === "clarification" || b.code === "setup-required" || b.code === "evidence")} onClick={() => void confirm()}>{resumeVersion.current === null ? "Confirm create draft" : "Confirm resume"}</button>}
        {previewExpired && <button type="button" disabled={pending} onClick={() => void prepare(run ?? undefined)}>Prepare again</button>}
      </div>
    </section>}
    {loaded && !run && !preview && <>
      <p>Provider and voice defaults will be shown in the server preview.</p>
      <button type="button" className={emptyAction === "preview" ? "secondary" : "primary"} disabled={pending}
        onClick={() => void prepare()}>{emptyAction === "preview" ? "Preview draft request" : "Generate draft"}</button>
    </>}
    <small>Closing this page does not cancel a run. Memory-mode runs reset on API restart; configured PostgreSQL retains them.</small>
  </section>;
}
