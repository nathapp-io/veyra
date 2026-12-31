"use client";

import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { Progress, nextStep, prerequisite, useProgress } from "./topic-progress";
import { Generate, TopicSections, type Destination } from "./topic-workspace";
import { BriefPanel, headSnapshot } from "./brief";
import { StudioRun } from "./studio-run";
import type { TopicInput } from "@veyra/contracts";
import { OutputsPanel } from "./outputs";
import { ResearchPanel, type ResearchDraft } from "./research";
import { SuggestionPanel } from "./suggestion-panel";
import type { AiOptions, AiPair, AiTestInput, AiTestResult, BriefView, Format, Result, Style, Topic } from "@veyra/contracts";

type Collection = "active" | "archived";
type FormatFilter = "All topics" | Format;
type SortOrder = "Newest first" | "Oldest first" | "Title A–Z";
type ViewMode = "grid" | "list";
type LoadState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; rows: Topic[] };
type DetailMode =
  | "studio"
  | "generate"
  | "research"
  | "brief"
  | "outputs"
  | "view"
  | "rename"
  | "confirm-archive"
  | "confirm-restore";
type WriteKind = "title" | "archive" | "restore";
type PendingKind = WriteKind | "reload";

const TITLE_MAX_LENGTH = 160;
const SAVE_TOPIC_ERROR = "Could not save this topic. Check the API and try again.";

const FORMAT_FILTERS: FormatFilter[] = ["All topics", "Post", "Video", "Both"];
const SORT_ORDERS: SortOrder[] = ["Newest first", "Oldest first", "Title A–Z"];
const FORMATS: Format[] = ["Post", "Video", "Both"];
const STYLES: Style[] = ["Color", "Simple", "Documentary"];

/**
 * Reads one topic collection or addresses one topic by UUID. The active
 * backlog and the archive are disjoint, so the selected collection decides
 * the query and nothing else.
 */
async function topics<T>(
  target: { collection: Collection } | { id: string },
  init?: RequestInit,
): Promise<T> {
  const url =
    "id" in target
      ? `/api/topics/${encodeURIComponent(target.id)}`
      : target.collection === "archived"
        ? "/api/topics?archived=true"
        : "/api/topics";
  const res = await fetch(url, init);
  if (!res.ok) throw Error("Topic request failed");
  const body: Result<T> = await res.json();
  if (body.ret !== 0) throw Error("Invalid topic");
  return body.data;
}

/** The confirmed summary of a topic's format and optional video treatment. */
function topicSummary(topic: Topic): string {
  return topic.style === undefined
    ? topic.format
    : `${topic.format} · ${topic.style}`;
}

/**
 * Count title characters the way the API's class-validator @Length predicate
 * does: supplementary characters count once and a variation selector
 * completing a presentation sequence adds no extra character.
 */
function titleLength(title: string): number {
  const presentationSequences = title.match(/[^\uFE0E\uFE0F][\uFE0E\uFE0F]/g) ?? [];
  const surrogatePairs = title.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g) ?? [];
  return title.length - presentationSequences.length - surrogatePairs.length;
}

/** The trimmed title must stay within the API's character limit. */
function validDraftTitle(title: string): boolean {
  const trimmed = title.trim();
  return trimmed !== "" && titleLength(trimmed) <= TITLE_MAX_LENGTH;
}

/** Both outputs satisfy the Post and Video tabs; the Both tab keeps only them. */
function matchesFormat(topic: Topic, filter: FormatFilter): boolean {
  if (filter === "All topics") return true;
  if (filter === "Both") return topic.format === "Both";
  return topic.format === filter || topic.format === "Both";
}

/** The API stores insertion order only, so Newest first is the server order. */
function ordered(rows: Topic[], order: SortOrder): Topic[] {
  if (order === "Oldest first") return [...rows].reverse();
  if (order === "Title A–Z") {
    return [...rows].sort((left, right) => left.title.localeCompare(right.title));
  }
  return rows;
}

function withCollection(
  state: Record<Collection, LoadState>,
  which: Collection,
  next: LoadState,
): Record<Collection, LoadState> {
  return { ...state, [which]: next };
}

/** A confirmed membership change makes the other collection stale. */
function invalidate(
  state: Record<Collection, LoadState>,
  which: Collection,
): Record<Collection, LoadState> {
  return state[which].status === "idle"
    ? state
    : withCollection(state, which, { status: "idle" });
}

const AI_PROMPT = "Reply with OK" as const;
const AI_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]*(?![\s\S])/;
const AI_CONNECTED = "Connected" as const;
const AI_FAILED = "Connection test failed" as const;

function isAiPair(value: unknown): value is AiPair {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const pair = value as Record<string, unknown>;
  return Object.keys(pair).length === 2 &&
    Object.hasOwn(pair, "provider") && Object.hasOwn(pair, "modelId") &&
    typeof pair.provider === "string" && AI_IDENTIFIER.test(pair.provider) &&
    typeof pair.modelId === "string" && AI_IDENTIFIER.test(pair.modelId);
}

function parseAiOptions(value: unknown): AiOptions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw Error("Invalid options");
  const envelope = value as Record<string, unknown>;
  if (envelope.ret !== 0 || typeof envelope.data !== "object" || envelope.data === null || Array.isArray(envelope.data)) throw Error("Invalid options");
  const data = envelope.data as Record<string, unknown>;
  if (data.prompt !== AI_PROMPT || !Array.isArray(data.pairs) || !data.pairs.every(isAiPair)) throw Error("Invalid options");
  return { prompt: AI_PROMPT, pairs: data.pairs };
}

/**
 * Only a successful envelope whose `data.connected` is exactly true reports a
 * permitted connection, so any other response is an ordinary failure.
 */
function isAiTestResult(value: unknown): value is AiTestResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const envelope = value as Record<string, unknown>;
  if (envelope.ret !== 0) return false;
  if (typeof envelope.data !== "object" || envelope.data === null || Array.isArray(envelope.data)) return false;
  return (envelope.data as Record<string, unknown>).connected === true;
}

function AiDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [options, setOptions] = useState<AiOptions | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [provider, setProvider] = useState("");
  const [modelId, setModelId] = useState("");
  const [preview, setPreview] = useState<AiTestInput | null>(null);
  const [sent, setSent] = useState<"idle" | "pending" | "connected" | "failed">("idle");
  // Each mounted dialog is its own session: dismissal ends it, so a settlement
  // that arrives afterwards belongs to a dialog nobody is looking at.
  const session = useRef(true);
  // Two activations in the same tick both render the pre-click state, so the
  // disabled control cannot stop the second dispatch: only a ref set inside
  // the handler does. It lives in this session, so dismissal drops it.
  const sending = useRef(false);
  // Each options read has its own token, so a settled earlier read can never
  // overwrite the choices a later Recheck delivered.
  const reading = useRef(0);

  useEffect(() => {
    session.current = true;
    return () => { session.current = false; };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    void loadOptions();
  }, []);

  /** Read the options again; Recheck uses it, so the dialog stays open. */
  async function loadOptions() {
    const token = (reading.current += 1);
    const current = () => session.current && reading.current === token;
    setLoadState("loading");
    try {
      const response = await fetch("/api/ai/options");
      if (!current()) return;
      if (!response.ok) throw Error("Options request failed");
      const parsed = parseAiOptions(await response.json());
      if (!current()) return;
      setOptions(parsed);
      setProvider("");
      setModelId("");
      setSent("idle");
      setLoadState("ready");
    } catch {
      if (current()) setLoadState("error");
    }
  }

  /**
   * Send the preview the creator confirmed. Only a fresh preview can be sent,
   * so a failure consumes it and leaves the creator to preview again.
   */
  async function sendTest() {
    const input = preview;
    if (input === null || sending.current) return;
    sending.current = true;
    setSent("pending");
    try {
      const response = await fetch("/api/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: input.provider,
          modelId: input.modelId,
          prompt: input.prompt,
        }),
      });
      if (!response.ok) throw Error("Test request failed");
      const result: unknown = await response.json();
      if (!isAiTestResult(result)) throw Error("Test request failed");
      if (!session.current) return;
      setPreview(null);
      setSent("connected");
    } catch {
      // The response text is never shown: only these two generic outcomes are.
      if (!session.current) return;
      setPreview(null);
      setSent("failed");
    } finally {
      // A dismissed session's guard is dropped with it, never shared with a
      // reopened dialog.
      if (session.current) sending.current = false;
    }
  }

  const providers = options === null ? [] : [...new Set(options.pairs.map((pair) => pair.provider))];
  const models = options?.pairs.filter((pair) => pair.provider === provider).map((pair) => pair.modelId) ?? [];
  const pending = sent === "pending";

  return (
    <dialog ref={dialogRef} className="dialog ai-dialog" aria-labelledby="ai-heading"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClose={onClose}>
      <div className="ai-content">
        <div className="detail-heading"><h2 id="ai-heading">Nax-AI</h2>
          <button type="button" className="secondary" aria-label="Close Nax-AI" onClick={onClose}>Close</button>
        </div>
        {loadState === "loading" && <p role="status">Loading providers…</p>}
        {loadState === "error" && <p role="alert">Cannot load providers</p>}
        {loadState === "ready" && options?.pairs.length === 0 && (
          <>
            <h3>Connect an AI model</h3>
            <p>Set VEYRA_AI_PAIRS and the provider credentials on the API host. Never enter secrets in the browser.</p>
            <ul>
              <li>Generate draft</li>
              <li>Idea and citation suggestions</li>
              <li>Writing assistance</li>
            </ul>
            <p>Every step can still be done by hand.</p>
          </>
        )}
        {(loadState === "error" || (loadState === "ready" && options?.pairs.length === 0)) && (
          <div className="dialog-actions">
            <button type="button" className="secondary" onClick={() => { void loadOptions(); }}>Recheck</button>
          </div>
        )}
        {sent === "connected" && <p role="status">{AI_CONNECTED}</p>}
        {sent === "failed" && <p role="alert">{AI_FAILED}</p>}
        {loadState === "ready" && options !== null && options.pairs.length > 0 && preview === null && sent !== "connected" && (
          <>
            <div className="field"><label htmlFor="ai-provider">Provider</label>
              <select id="ai-provider" value={provider} onChange={(event) => { setProvider(event.target.value); setModelId(""); }}>
                <option value="">Select a provider</option>{providers.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </div>
            <div className="field"><label htmlFor="ai-model">Model</label>
              <select id="ai-model" value={modelId} disabled={provider === ""} onChange={(event) => setModelId(event.target.value)}>
                <option value="">Select a model</option>{models.map((value, index) => <option key={`${value}-${index}`} value={value}>{value}</option>)}
              </select>
            </div>
            <div className="dialog-actions"><button type="button" className="primary" disabled={provider === "" || modelId === ""}
              onClick={() => { setSent("idle"); setPreview({ provider, modelId, prompt: options.prompt }); }}>Preview request</button></div>
          </>
        )}
        {preview !== null && <>
          <div className="ai-preview" data-testid="ai-preview">
            <div className="field"><span>Provider</span><p>{preview.provider}</p></div>
            <div className="field"><span>Model</span><p>{preview.modelId}</p></div>
            <div className="field"><span>Prompt</span><p>{preview.prompt}</p></div>
          </div>
          <p className="ai-charge-warning">This request may incur provider charges.</p>
          {pending && <p role="status">Testing connection…</p>}
          <div className="dialog-actions">
            <button type="button" className="secondary" disabled={pending}
              onClick={() => { setSent("idle"); setPreview(null); }}>Cancel</button>
            <button type="button" className="primary" disabled={pending}
              onClick={() => { void sendTest(); }}>Send test</button>
          </div>
        </>}
      </div>
    </dialog>
  );
}

export default function Studio() {
  const [collection, setCollection] = useState<Collection>("active");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collections, setCollections] = useState<Record<Collection, LoadState>>({
    active: { status: "loading" },
    archived: { status: "idle" },
  });
  const [query, setQuery] = useState("");
  const [format, setFormat] = useState<FormatFilter>("All topics");
  const [order, setOrder] = useState<SortOrder>("Newest first");
  const [view, setView] = useState<ViewMode>("grid");
  const [dialogOpen, setDialogOpen] = useState(false);
  // Each opening and dismissal of the New topic dialog is its own session, so
  // a save that answers late settles into the dialog that asked for it only.
  const dialogSession = useRef(0);
  const [aiOpen, setAiOpen] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [newStudio, setNewStudio] = useState<TopicInput | null>(null);
  const draftTitleRef = useRef("");
  const [draftFormat, setDraftFormat] = useState<Format>("Post");
  const [draftStyle, setDraftStyle] = useState<Style>("Color");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [detail, setDetail] = useState<Topic | null>(null);
  // Whether the Overview has read an existing run for the open topic. The
  // header action then labels Generate draft as Open draft run.
  const [hasRun, setHasRun] = useState(false);
  const [returnTool, setReturnTool] = useState<Destination>();
  const [detailMode, setDetailMode] = useState<DetailMode>("view");
  // Each opening of a topic is a distinct session, so delayed responses from
  // an earlier opening cannot initialize the new session's view or draft.
  const [detailSession, setDetailSession] = useState(0);
  // The unsaved direction draft lives above the Brief/Research switch so it
  // survives checking sources and is scoped to the currently open topic. It is
  // seeded once per topic session from the initial confirmed head.
  const [researchDraft, setResearchDraft] = useState<ResearchDraft>();
  const [direction, setDirection] = useState("");
  const directionRef = useRef({ initialized: false, touched: false });
  // The last confirmed brief view lives here too: opening Research unmounts
  // BriefPanel, and a failed refresh on return must still show the confirmed
  // preview, counts and history of this topic session.
  const [briefView, setBriefView] = useState<BriefView | null>(null);
  const [researchReturn, setResearchReturn] = useState<"view" | "brief">(
    "view",
  );
  const [renameTitle, setRenameTitle] = useState("");
  const [pending, setPending] = useState<PendingKind | null>(null);
  const [writeError, setWriteError] = useState("");
  const pendingRef = useRef(false);
  const recoveryToken = useRef(0);
  const detailTopicRef = useRef<Topic | null>(null);
  const requests = useRef<Record<Collection, number>>({
    active: 0,
    archived: 0,
  });
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [destination, setDestination] = useState<Destination>("view");
  // The Outputs draft lives inside the panel, so the panel reports whether it
  // holds unsaved text and the navigation below asks before dropping it.
  const outputsDirty = useRef(false);
  const motionWarning = useRef("");
  const setMotionWarning = useCallback((message: string) => {
    motionWarning.current = message;
  }, []);

  const setOutputsDirty = useCallback((dirty: boolean) => {
    outputsDirty.current = dirty;
  }, []);

  /**
   * Unsaved Outputs text is only discarded once the creator confirms it. The
   * guard stays armed here: only the panel itself reports that the draft is
   * gone, when it unmounts or discards, so a confirmation that does not
   * actually drop the draft cannot silence a later one.
   */
  const confirmOutputsDiscard = useCallback(() => {
    if (motionWarning.current && !window.confirm(motionWarning.current)) return false;
    if (!outputsDirty.current) return true;
    return window.confirm("Discard the unsaved text?");
  }, []);

  const load = useCallback(async (which: Collection) => {
    const token = requests.current[which] + 1;
    requests.current[which] = token;
    setCollections((prev) => withCollection(prev, which, { status: "loading" }));
    try {
      const rows = await topics<Topic[]>({ collection: which });
      // A response belongs to the collection it asked for; a later request for
      // the same collection supersedes it.
      if (requests.current[which] !== token) return null;
      setCollections((prev) =>
        withCollection(prev, which, { status: "ready", rows }),
      );
      return rows;
    } catch {
      if (requests.current[which] !== token) return null;
      setCollections((prev) => withCollection(prev, which, { status: "error" }));
      return null;
    }
  }, []);

  useEffect(() => {
    void load("active");
  }, [load]);

  /** Typing marks the draft as the creator's own, so it is never reseeded. */
  const editDirection = useCallback((value: string) => {
    directionRef.current.touched = true;
    setDirection(value);
  }, []);

  /**
   * Seed the draft once per topic session from the initial confirmed head.
   * Returning from Research, inspecting history or refreshing evidence keeps
   * whatever the creator has typed.
   */
  const initializeDirection = useCallback((value: string) => {
    if (directionRef.current.initialized) return;
    directionRef.current.initialized = true;
    if (!directionRef.current.touched) setDirection(value);
  }, []);

  /** Closing the topic ends the session, so no draft carries over. */
  const resetDirection = useCallback(() => {
    directionRef.current = { initialized: false, touched: false };
    setDirection("");
    setResearchDraft(undefined);
  }, []);

  /** A new topic session starts without the previous session's confirmed view. */
  const resetBriefView = useCallback(() => setBriefView(null), []);

  useEffect(() => {
    if (!drawerOpen) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [drawerOpen]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dialogOpen && !dialog.open) dialog.showModal();
    if (!dialogOpen && dialog.open) dialog.close();
  }, [dialogOpen]);

  function address(topic: Topic, which: Collection) {
    return "?topic=" + encodeURIComponent(topic.id) + (which === "archived" ? "&archive=1" : "");
  }

  function detailAddress(topic: Topic) {
    const section = detailMode === "outputs" ? destination : detailMode;
    const overview = ["view", "rename", "confirm-archive", "confirm-restore"].includes(section);
    return address(topic, collection) + (overview ? "" : "&section=" + section);
  }

  const savedDirection = briefView ? headSnapshot(briefView)?.direction ?? "" : "";
  const pendingNotes = !!detail && !!(
    researchDraft?.value || researchDraft?.text ||
    (directionRef.current.touched && direction !== savedDirection)
  );
  const confirmTopicExit = () => confirmOutputsDiscard() &&
    (!pendingNotes || window.confirm("Discard unfinished research or brief direction?"));
  const preventNoteLoss = useEffectEvent((e:BeforeUnloadEvent)=>{
    if (pendingNotes) e.preventDefault();
  });

  const restorePage = useEffectEvent(() => {
    const params = new URLSearchParams(location.search);
    const id = params.get("topic");
    const which = params.has("archive") ? "archived" : "active";
    if (detail) {
      if (id === detail.id) return;
      if (pendingRef.current || !confirmTopicExit()) {
        history.pushState(null, "", detailAddress(detail));
        return;
      }
      applyDetail(null);
      resetDirection();
      resetBriefView();
    }
    if (!id) return;
    const list = collections[which];
    if (list.status === "idle") {
      setCollection(which);
      void load(which);
    } else if (list.status === "ready") {
      const match = list.rows.find(t => t.id === id);
      setCollection(which);
      if (match) {
        openTopic(match, false, false);
        const target = params.get("section");
        if (target === "research" || target === "brief" || target === "outputs" ||
            ((target === "generate" || target === "studio") && which === "active") ||
            (target === "post" && match.format !== "Video") ||
            (match.format !== "Post" && (target === "video" || target === "media" || target === "narration" || target === "preview"))) {
          navigate(target);
        }
      } else history.replaceState(null, "", location.pathname);
    }
  });

  useEffect(() => {
    if (!detailTopicRef.current) restorePage();
  }, [collections]);

  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (detail && !aiOpen && !dialogOpen && event.key === "Escape" && !event.defaultPrevented) closeDetail();
  });

  useEffect(() => {
    const back = () => restorePage();
    const escape = (e: KeyboardEvent) => onEscape(e);
    const preventLoss = (e: BeforeUnloadEvent) => {
      if (outputsDirty.current || motionWarning.current) e.preventDefault();
      preventNoteLoss(e);
    };
    window.addEventListener("popstate", back);
    window.addEventListener("keydown", escape);
    window.addEventListener("beforeunload", preventLoss);
    return () => {
      window.removeEventListener("popstate", back);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("beforeunload", preventLoss);
    };
  }, []);

  useEffect(() => {
    document.title = detail ? detail.title + " · Veyra" : "Veyra · Topic studio";
    if (detail) {
      const url = detailAddress(detail);
      if (location.search !== url) history.replaceState(null, "", url);
      window.scrollTo(0,0);
      document.getElementById("topic-detail-heading")?.focus({preventScroll:true});
    }
  }, [detail, detailMode, destination, collection]);

  function navigate(target: Destination) {
    if (pendingRef.current || !confirmOutputsDiscard()) return;
    if (detailMode==="outputs" && (target==="research" || target==="brief")) setReturnTool(destination);
    else if(target!=="brief" && target!=="research") setReturnTool(undefined);
    setResearchReturn("view");
    setDestination(target);
    setDetailMode(target === "brief" || target === "research" || target === "generate" || target === "studio" || target === "view" ? target : "outputs");
  }

  function applyDetail(topic: Topic | null) {
    if (!topic && new URLSearchParams(location.search).has("topic")) {
      history.replaceState(null, "", location.pathname);
    }
    detailTopicRef.current = topic;
    setDetail(topic);
  }

  function openTopic(topic: Topic, generate = false, push = true): boolean {
    if (!confirmTopicExit()) return false;
    pendingRef.current = false;
    recoveryToken.current += 1;
    setPending(null);
    if (push) history.pushState(null, "", address(topic, collection));
    applyDetail(topic);
    setReturnTool(undefined);
    setDestination("view");
    setDetailMode(generate ? "generate" : "view");
    setRenameTitle(topic.title);
    setWriteError("");
    setHasRun(false);
    resetDirection();
    resetBriefView();
    setResearchReturn("view");
    setDetailSession((session) => session + 1);
    return true;
  }

  function closeDetail() {
    if (pendingRef.current) return;
    if (!confirmTopicExit()) return;
    recoveryToken.current += 1;
    applyDetail(null);
    setDetailMode("view");
    setRenameTitle("");
    setWriteError("");
    setHasRun(false);
    resetDirection();
    resetBriefView();
    setResearchReturn("view");
  }

  /** Reload the collection behind a failed write and sync the detail to it. */
  async function reloadCurrent() {
    if (pendingRef.current || detail === null) return;
    // Serialize the recovery read with writes and detail changes, and ignore
    // its result if the detail, selection or dialog identity moved on.
    const token = ++recoveryToken.current;
    const topicId = detail.id;
    const which = collection;
    pendingRef.current = true;
    setPending("reload");
    try {
      const rows = await load(which);
      if (recoveryToken.current !== token) return;
      if (rows === null) return;
      if (detailTopicRef.current?.id !== topicId) return;
      setWriteError("");
      const confirmed = rows.find((row) => row.id === topicId);
      if (confirmed === undefined) {
        applyDetail(null);
        setDetailMode("view");
        setRenameTitle("");
        return;
      }
      applyDetail(confirmed);
      setRenameTitle(confirmed.title);
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  }

  async function submitWrite(
    kind: WriteKind,
    change: { title: string } | { archived: boolean },
  ) {
    if (detail === null || pendingRef.current) return;
    if (kind !== "title" && !confirmTopicExit()) return;
    pendingRef.current = true;
    setPending(kind);
    setWriteError("");
    try {
      const saved = await topics<Topic>(
        { id: detail.id },
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(change),
        },
      );
      if (kind === "title") {
        // Only the matching UUID takes the confirmed server-returned title.
        setCollections((prev) =>
          prev.active.status === "ready"
            ? withCollection(prev, "active", {
                status: "ready",
                rows: prev.active.rows.map((row) =>
                  row.id === saved.id ? saved : row,
                ),
              })
            : prev,
        );
        if (detailTopicRef.current?.id === saved.id) {
          applyDetail(saved);
          setRenameTitle(saved.title);
        }
        setDetailMode("view");
      } else {
        const from: Collection = kind === "archive" ? "active" : "archived";
        const other: Collection = kind === "archive" ? "archived" : "active";
        // Remove only the confirmed UUID; the other collection reloads from
        // the server when selected so insertion order stays authoritative.
        requests.current[other] += 1;
        setCollections((prev) => {
          const source = prev[from];
          const updated =
            source.status === "ready"
              ? withCollection(prev, from, {
                  status: "ready",
                  rows: source.rows.filter((row) => row.id !== saved.id),
                })
              : prev;
          return invalidate(updated, other);
        });
        applyDetail(null);
        setDetailMode("view");
      }
    } catch {
      if (kind !== "title") {
        // The membership change may have committed before its response was
        // lost, so the opposite collection is no longer confirmed.
        const other: Collection = kind === "archive" ? "archived" : "active";
        requests.current[other] += 1;
        setCollections((prev) => invalidate(prev, other));
      }
      setWriteError(
        kind === "title"
          ? "Could not save the title. Reload the collection and try again."
          : "Could not update this topic. Reload the collection and try again.",
      );
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  }

  function selectCollection(which: Collection) {
    setDrawerOpen(false);
    // Selecting the collection already shown navigates nowhere, so it must not
    // ask to discard the draft that stays on screen.
    if (which === collection) return;
    if (!confirmTopicExit()) return;
    recoveryToken.current += 1;
    setCollection(which);
    const state = collections[which];
    if (state.status === "idle" || state.status === "error") void load(which);
  }

  function openDialog() {
    // Each opening is a distinct dialog session, so a late response from an
    // earlier preview save cannot reset or navigate over this new draft.
    dialogSession.current += 1;
    setNewStudio(null);
    draftTitleRef.current = "";
    setDraftTitle("");
    setDraftFormat("Post");
    setDraftStyle("Color");
    setSaveError("");
    setDialogOpen(true);
  }

  /** Dismiss the dialog and end its session, ignoring any later settlement. */
  function closeDialog() {
    dialogSession.current += 1;
    setDialogOpen(false);
  }

  /** Save one new topic and show it in the active collection. */
  async function createTopic(input: TopicInput): Promise<Topic> {
    const saved = await topics<Topic>(
      { collection: "active" },
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    // The Studio presents the returned topic, not the unconfirmed fields.
    setCollections((prev) =>
      prev.active.status === "ready"
        ? withCollection(prev, "active", {
            status: "ready",
            rows: [saved, ...prev.active.rows],
          })
        : prev,
    );
    if (collections.active.status !== "ready") void load("active");
    setCollection("active");
    return saved;
  }

  async function create() {
    const title = draftTitle.trim();
    if (!validDraftTitle(draftTitle) || saving) return;
    setSaving(true);
    setSaveError("");
    try {
      await createTopic({
        title,
        format: draftFormat,
        ...(draftFormat === "Post" ? {} : { style: draftStyle }),
      });
      closeDialog();
      setDraftTitle("");
    } catch {
      setSaveError(SAVE_TOPIC_ERROR);
    } finally {
      setSaving(false);
    }
  }

  /**
   * Save the previewed new topic once, close the dialog and open Research for
   * the returned topic. A failure keeps the preview open with the save error.
   * The save belongs to the dialog session that asked for it: when the creator
   * dismissed that dialog while it was in flight, the saved topic still joins
   * the library, but its late answer resets nothing and navigates nowhere.
   */
  async function savePreviewTopic(input: TopicInput): Promise<void> {
    const session = dialogSession.current;
    let saved: Topic;
    try {
      saved = await createTopic(input);
    } catch {
      throw Error(SAVE_TOPIC_ERROR);
    }
    if (dialogSession.current !== session) return;
    closeDialog();
    setNewStudio(null);
    setDraftTitle("");
    if (openTopic(saved)) navigate("research");
  }

  const current = collections[collection];
  const progress = useProgress(collection==="active" && current.status==="ready" ? current.rows : null, detail ? detailMode : "library");
  const detailProgress = detail ? progress?.get(detail.id) : undefined;
  // One primary action in the topic header for the sections without an editor
  // of their own. Editor sections keep their own primary action, the guided
  // studio offers none, archived topics and the rename and confirmation views
  // show none, and an archived topic reads no progress.
  const nextAction = detail === null ? null : nextStep(detail, detailProgress);
  const headerSection = ["view", "research", "brief", "generate"];
  const headerAction =
    detail !== null && collection === "active" &&
    headerSection.includes(detailMode) && nextAction !== null;
  const headerLabel =
    nextAction === null
      ? ""
      : hasRun && nextAction[1] === "Generate draft"
        ? "Open draft run"
        : nextAction[1];
  const rows = current.status === "ready" ? current.rows : [];
  const needle = query.trim().toLowerCase();
  const visible = ordered(
    rows.filter(
      (topic) =>
        matchesFormat(topic, format) &&
        (needle === "" || topic.title.toLowerCase().includes(needle)),
    ),
    order,
  );
  const state = current.status === "idle" ? "loading" : current.status;

  return (
    <div className={detail ? "studio topic-open" : "studio"}>
      <aside id="studio-rail" className={drawerOpen ? "open" : undefined}>
        <div className="brand">
          <img src="/icon.svg" width={36} height={36} alt="" />
          <span>Veyra</span>
          <button
            type="button"
            className="square"
            aria-label="Close navigation"
            onClick={() => setDrawerOpen(false)}
          >
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <p className="eyebrow">Library</p>
        <nav aria-label="Collections">
          <button
            type="button"
            className={collection === "active" ? "selected" : undefined}
            aria-current={collection === "active" ? "page" : undefined}
            onClick={() => selectCollection("active")}
          >
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 5h7v7H4zM13 5h7v7h-7zM4 14h7v5H4zM13 14h7v5h-7z" />
            </svg>
            Topics
          </button>
          <button
            type="button"
            className={collection === "archived" ? "selected" : undefined}
            aria-current={collection === "archived" ? "page" : undefined}
            onClick={() => selectCollection("archived")}
          >
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 7h16v13H4zM3 4h18v3H3zM9 12h6" />
            </svg>
            Archive
          </button>
          <button type="button" onClick={() => window.open("/social", "_blank", "noopener")}>
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v13H9l-5 4zM8 9h8M8 13h5" /></svg>
            Social studio
          </button>
          <button type="button" aria-label="Nax-AI" onClick={() => { setDrawerOpen(false); setAiOpen(true); }}>
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1m0-12.8-2.1 2.1m-8.6 8.6-2.1 2.1M8 9h8v6H8z" /></svg>
            Nax-AI
          </button>
        </nav>
      </aside>

      <div id="workspace">
        <header>
          <button
            type="button"
            className="square menu"
            aria-label="Open navigation"
            aria-expanded={drawerOpen}
            aria-controls="studio-rail"
            onClick={() => setDrawerOpen(true)}
          >
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>
          <label className="search">
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-4-4" />
            </svg>
            <input
              type="search"
              aria-label="Search topics"
              placeholder="Search topics"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="grow" />
          <span className="local">
            <i className="dot" aria-hidden="true" />
            Local studio
          </span>
        </header>

        <main>
          <div className="heading">
            <h1>{collection === "archived" ? "Archive" : "Topics"}</h1>
            {current.status === "ready" && (
              <p className="count-line">
                <span className="count" data-role="count">
                  {visible.length}
                </span>
                <span className="muted">{rows.length===visible.length ? rows.length===1?"topic":"topics" : "of "+rows.length+" topics"}</span>
              </p>
            )}
            <button type="button" className="primary" onClick={openDialog}>
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
              New topic
            </button>
          </div>

          <div className="tools">
            <div className="tabs" role="group" aria-label="Format filter">
              {FORMAT_FILTERS.map((filter) => (
                <button
                  key={filter}
                  type="button"
                  className={format === filter ? "selected" : undefined}
                  aria-pressed={format === filter}
                  onClick={() => setFormat(filter)}
                >
                  {filter}
                </button>
              ))}
            </div>
            <div className="actions">
              <select
                aria-label="Sort topics"
                value={order}
                onChange={(event) => setOrder(event.target.value as SortOrder)}
              >
                {SORT_ORDERS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
              <div className="switch" role="group" aria-label="Layout">
                <button
                  type="button"
                  className={view === "grid" ? "selected" : undefined}
                  aria-pressed={view === "grid"}
                  aria-label="Grid view"
                  onClick={() => setView("grid")}
                >
                  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 5h7v7H4zM13 5h7v7h-7zM4 14h7v5H4zM13 14h7v5h-7z" />
                  </svg>
                </button>
                <button
                  type="button"
                  className={view === "list" ? "selected" : undefined}
                  aria-pressed={view === "list"}
                  aria-label="List view"
                  onClick={() => setView("list")}
                >
                  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 6h16M4 12h16M4 18h16" />
                  </svg>
                </button>
              </div>
            </div>
          </div>

          <div
            className="collection-status"
            role="status"
            aria-live="polite"
            data-role="collection-status"
            data-state={state}
          >
            {state === "loading" && <p>Loading topics…</p>}
            {state === "error" && (
              <div className="alert panel" role="alert">
                <p>Could not load topics. Check the API and try again.</p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void load(collection)}
                >
                  Retry
                </button>
              </div>
            )}
            {state === "ready" && visible.length === 0 && (
              <p className="empty">
                {rows.length === 0
                  ? collection === "archived"
                    ? "No archived topics yet."
                    : "No topics yet. Create your first topic to get started."
                  : "No topics match this search and filter."}
              </p>
            )}
          </div>

          {state === "ready" && visible.length > 0 && (
            <div className={view === "list" ? "grid list" : "grid"}>
              {visible.map((topic) => (
                <TopicCard
                  key={topic.id}
                  topic={topic}
                  progress={progress?.get(topic.id)}
                  loading={!progress}
                  resume={target=>{openTopic(topic);navigate(target)}}
                  active={collection === "active"}
                  onOpen={openTopic}
                />
              ))}
            </div>
          )}

          <footer>
            Demo topics clear on API restart; configured PostgreSQL storage
            preserves topics.
          </footer>
        </main>
      </div>

      <dialog
        ref={dialogRef}
        className="dialog"
        aria-labelledby="new-topic-heading"
        onCancel={(event) => {
          event.preventDefault();
          if (!saving) closeDialog();
        }}
        onClose={() => {
          if (!saving) closeDialog();
        }}
      >
        <form hidden={newStudio !== null}
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <h2 id="new-topic-heading">New topic</h2>
          <div className="field">
            <label htmlFor="topic-title">Title</label>
            <input
              id="topic-title"
              value={draftTitle}
              onChange={(event) => { draftTitleRef.current = event.target.value; setDraftTitle(event.target.value); }}
              placeholder="What do you want to explore?"
              disabled={saving}
              required
            />
          </div>
          <fieldset disabled={saving}>
            <legend>Format</legend>
            <div className="choices">
              {FORMATS.map((option) => (
                <label key={option} className="choice">
                  <input
                    type="radio"
                    name="format"
                    value={option}
                    checked={draftFormat === option}
                    onChange={() => setDraftFormat(option)}
                  />
                  {option}
                </label>
              ))}
            </div>
          </fieldset>
          {draftFormat !== "Post" && (
            <div className="field">
              <label htmlFor="topic-style">Video style</label>
              <select
                id="topic-style"
                value={draftStyle}
                onChange={(event) =>
                  setDraftStyle(event.target.value as Style)
                }
                disabled={saving}
              >
                {STYLES.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          )}
          {saveError !== "" && <p role="alert">{saveError}</p>}
          <div className="dialog-actions">
            <button
              type="button"
              className="secondary"
              onClick={() => closeDialog()}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="secondary"
              disabled={saving || !validDraftTitle(draftTitle)}
            >
              {saving ? "Creating…" : "Create topic"}
            </button>
            <button type="button" className="primary" disabled={saving || !validDraftTitle(draftTitle)}
              onClick={() => setNewStudio({title: draftTitle.trim(), format: draftFormat, ...(draftFormat === "Post" ? {} : {style: draftStyle})})}>Generate draft</button>
          </div>
          <p className="info">Create topic saves your idea privately. AI drafting requires a separate confirmation.</p>
        </form>
        {dialogOpen && newStudio && <StudioRun input={newStudio} prepareOnOpen onCancel={() => setNewStudio(null)} onSaveNewTopic={savePreviewTopic} onStarted={run => {
          const created: Topic = {...newStudio, id: run.topicId};
          closeDialog();
          setNewStudio(null);
          setCollection("active");
          void load("active");
          openTopic(created);
        }} />}
        {dialogOpen && !newStudio && <SuggestionPanel kind="topic" disabled={saving} applyDisabled={draftTitle.trim() !== ""} onApply={(text) => {
          if (!saving && draftTitleRef.current.trim() === "") {
            draftTitleRef.current = text;
            setDraftTitle(text);
          }
        }} />}
      </dialog>

      {detail !== null && (
        <main className={"topic-page dialog " + (detailMode === "outputs" ? "outputting" : "mode-" + detailMode)}
          data-role="topic-detail" aria-labelledby="topic-detail-heading">
          <div className="detail">
            <div className="topic-bar">
              <button type="button" aria-label={collection === "archived" ? "Back to Archive" : "Back to Topics"} title="Back to library" onClick={closeDetail} disabled={pending !== null}>
                ← {collection === "archived" ? "Archive" : "Topics"}
              </button>
              <span className="topic-brand"><img src="/icon.svg" width={24} height={24} alt="" />Veyra</span>
            </div>
            <div className="topic-header">
              <div>
                <p className="eyebrow" data-part="detail-meta">{topicSummary(detail)}</p>
                <h1 id="topic-detail-heading" data-part="detail-title" tabIndex={-1}>{detail.title}</h1>
              </div>
              <details className="topic-social">
                <summary>Social</summary>
                {detail.format !== "Post" && (
                  <a className="social-link" href={"/social?production=" + encodeURIComponent(detail.id)} target="_blank" rel="noopener">Linked video drafts ↗</a>
                )}
                <a className="social-link" target="_blank" rel="noopener" href={"/social?topic=" + encodeURIComponent(detail.id)}>Plan social posts ↗</a>
              </details>
              {headerAction && nextAction !== null && (
                <button className="primary generate-button" type="button"
                  onClick={() => navigate(nextAction[0])}
                  disabled={pending !== null || progress === undefined}>
                  {headerLabel}
                </button>
              )}
              {collection === "active" && detailMode !== "generate" && <button className="secondary generate-button" type="button"
                onClick={() => navigate("generate")} disabled={pending !== null}>
                Work by hand
              </button>}
            </div>
            {detailMode === "view" && collection==="active" && <Progress topic={detail} row={detailProgress} loading={!progress} go={navigate} action={false}/>}
            {detailMode === "view" && <h2 className="topic-heading">Workspace</h2>}
            {(["view","research","brief","outputs","generate","studio"] as string[]).includes(detailMode) &&
              <TopicSections topic={detail} go={navigate} disabled={pending !== null}
                current={detailMode === "outputs" ? destination : detailMode as Destination} />}
            {detailMode === "generate" && <Generate key={detail.id} topic={detail} go={navigate} progress={detailProgress}/>}
            {collection === "active" && (detailMode === "view" || detailMode === "studio") && <StudioRun key={`${detail.id}-${detailMode}`} topic={detail}
              prepareOnOpen={detailMode === "studio"} editDetails={() => navigate("outputs")} onDirtyChange={setOutputsDirty} onResearch={() => navigate("research")}
              onRunChange={detailMode === "view" ? (run) => setHasRun(run !== null) : undefined}
              hideEmpty={detailMode === "view"} />}
            {writeError !== "" && (
              <div className="alert panel" role="alert" data-role="write-recovery">
                <p>{writeError}</p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void reloadCurrent()}
                  disabled={pending !== null}
                >
                  Reload
                </button>
              </div>
            )}
            {detailMode === "research" && (
              <ResearchPanel draft={researchDraft} onDraft={setResearchDraft}
                key={`research-${detailSession}`}
                onPrepare={collection==="active" && researchReturn==="view" ? ()=>navigate("brief"):undefined}
                topicId={detail.id}
                backLabel={
                  researchReturn === "brief" ? "Back to brief" : "Back to topic"
                }
                onBack={() => setDetailMode(researchReturn)}
              />
            )}
            {detailMode==="brief" && returnTool && briefView?.history.some(e=>!e.needsReview) &&
              <button className="primary" type="button" onClick={()=>navigate(returnTool)}>Return to {returnTool==="video"?"storyboard":returnTool}</button>}
            {detailMode === "brief" && (
              <BriefPanel
                key={`brief-${detailSession}`}
                topicId={detail.id}
                view={briefView}
                onView={setBriefView}
                direction={direction}
                onDirectionChange={editDirection}
                onInitialDirection={initializeDirection}
                onCheckSources={() => {
                  setResearchReturn("brief");
                  setDetailMode("research");
                }}
                onBackToTopics={closeDetail}
              />
            )}
            {detailMode === "outputs" && (
              <OutputsPanel
                key={`outputs-${detailSession}-${destination}`}
                start={destination}
                topicTitle={detail.title}
                prerequisite={prerequisite(detailProgress)}
                go={navigate}
                topicId={detail.id}
                format={detail.format}
                style={detail.style}
                archived={collection === "archived"}
                onBack={() => setDetailMode("view")}
                onMotionWarning={setMotionWarning}
                onDirtyChange={setOutputsDirty}
              />
            )}
            {detailMode === "view" && (
              <div className="topic-management">
                <button type="button" className="secondary" disabled={pending !== null}
                  onClick={() => navigate("outputs")}>Outputs</button>
                {collection === "active" ? (
                  <>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        if (!confirmOutputsDiscard()) return;
                        setRenameTitle(detail.title);
                        setDetailMode("rename");
                      }}
                      disabled={pending !== null}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        if (confirmOutputsDiscard()) setDetailMode("confirm-archive");
                      }}
                      disabled={pending !== null}
                    >
                      Archive topic
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="primary"
                    onClick={() => setDetailMode("confirm-restore")}
                    disabled={pending !== null}
                  >
                    Restore topic
                  </button>
                )}
              </div>
            )}
            {detailMode === "rename" && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const title = renameTitle.trim();
                  if (!validDraftTitle(renameTitle)) return;
                  void submitWrite("title", { title });
                }}
              >
                <div className="field">
                  <label htmlFor="detail-topic-title">Topic title</label>
                  <input
                    id="detail-topic-title"
                    value={renameTitle}
                    onChange={(event) => setRenameTitle(event.target.value)}
                    disabled={pending !== null}
                    required
                  />
                </div>
                <div className="dialog-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setDetailMode("view")}
                    disabled={pending !== null}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="primary"
                    data-role="write-confirm"
                    disabled={pending !== null || !validDraftTitle(renameTitle)}
                  >
                    {pending === "title" ? "Saving…" : "Save title"}
                  </button>
                </div>
              </form>
            )}
            {detailMode === "confirm-archive" && (
              <div className="confirm">
                <p>Archive this topic? It moves from Topics to Archive.</p>
                <div className="dialog-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setDetailMode("view")}
                    disabled={pending !== null}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="primary"
                    data-role="write-confirm"
                    onClick={() => void submitWrite("archive", { archived: true })}
                    disabled={pending !== null}
                  >
                    {pending === "archive" ? "Archiving…" : "Archive topic"}
                  </button>
                </div>
              </div>
            )}
            {detailMode === "confirm-restore" && (
              <div className="confirm">
                <p>Restore this topic? It returns to Topics.</p>
                <div className="dialog-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setDetailMode("view")}
                    disabled={pending !== null}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="primary"
                    data-role="write-confirm"
                    onClick={() => void submitWrite("restore", { archived: false })}
                    disabled={pending !== null}
                  >
                    {pending === "restore" ? "Restoring…" : "Restore topic"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </main>
      )}
      {aiOpen && <AiDialog onClose={() => setAiOpen(false)} />}
    </div>
  );
}

function TopicCard({
  topic,
  progress, loading, resume,
  active,
  onOpen,
}: {
  topic: Topic;
  progress?: import("@veyra/contracts").TopicProgress;
  loading:boolean;
  resume:(target: Destination)=>void;
  active: boolean;
  onOpen: (topic: Topic, generate?: boolean) => void;
}) {
  const summary = topicSummary(topic);
  return (
    <article className="card" data-topic-id={topic.id}>

      <div className="body">
        <h2 data-part="title">{topic.title}</h2>
        <p className="info" data-part="meta">
          {summary}
        </p>
        {active && <Progress topic={topic} row={progress} loading={loading} go={resume}/>}
        <div className="topic-links">
        <button
          type="button"
          className="secondary open-topic"
          aria-label={`Open ${topic.title} (${summary})`}
          onClick={() => onOpen(topic)}
        >
          Open
        </button>
        {active && <button type="button" className="secondary" onClick={() => onOpen(topic, true)}>
          Work by hand
        </button>}
        </div>
      </div>
    </article>
  );
}
