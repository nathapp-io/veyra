"use client";

import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { BrandSelect, TopicBrand } from "./topic-brand";
import { TopicPick } from "./topic-pick";
import { savePick } from "./use-automation";
import { useBrands } from "./use-brands";
import { Progress, nextStep, prerequisite, useProgress } from "./topic-progress";
import { Generate, TopicSections, type Destination } from "./topic-workspace";
import { TopicPipeline } from "./topic-pipeline";
import { BriefPanel, headSnapshot } from "./brief";
import { StudioRun } from "./studio-run";
import type { TopicInput } from "@veyra/contracts";
import { OutputsPanel } from "./outputs";
import { ResearchPanel, type ResearchDraft } from "./research";
import { SuggestionPanel } from "./suggestion-panel";
import { Rail } from "./rail";
import type { BriefView, RunView, Format, Result, Style, Topic } from "@veyra/contracts";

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
  if (!res.ok) throw Error("Topic request failed", { cause: res.status });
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

export default function Studio() {
  const [collection, setCollection] = useState<Collection>("active");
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
  const [draftTitle, setDraftTitle] = useState("");
  const [draftBrand, setDraftBrand] = useState("");
  const [draftPick, setDraftPick] = useState(false);
  const [pickNote, setPickNote] = useState("");
  const [newStudio, setNewStudio] = useState<TopicInput | null>(null);
  const draftTitleRef = useRef("");
  const [draftFormat, setDraftFormat] = useState<Format>("Post");
  const [draftStyle, setDraftStyle] = useState<Style>("Color");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [detail, setDetail] = useState<Topic | null>(null);
  // Whether the Overview has read an existing run for the open topic. The
  // header action then labels Generate draft as Open draft run.
  // Undefined until it was read, so its stages are not called Not started early.
  const [draftRun, setDraftRun] = useState<RunView | null | "failed">();
  const hasRun = !!draftRun && draftRun !== "failed";
  // Counts moments when saved work may have changed on the Overview itself.
  const [refresh, setRefresh] = useState(0);
  const seenRun = useRef<string | null>(null);
  const keepPlace = useRef(false);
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
    // Leaving can also cut off a save in progress or lose a typed new name.
    const renaming = detail !== null && detailMode === "rename" && renameTitle !== detail.title;
    if (pendingNotes || renaming || pendingRef.current) e.preventDefault();
  });

  const restorePage = useEffectEvent((back = false) => {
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
    if (!id) {
      // Back and Forward can land on either list, so show the one named.
      if (back && which !== collection) showCollection(which);
      return;
    }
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
      } else history.replaceState(null, "", location.pathname + (which === "archived" ? "?archive=1" : ""));
    }
  });

  useEffect(() => {
    if (!detailTopicRef.current) restorePage();
  }, [collections]);

  // Without an open topic the address names the collection. The first visit
  // reads it, so a link to the archive opens the archive.
  const archiveLink = useRef(true);
  const syncCollection = useEffectEvent(() => {
    const params = new URLSearchParams(location.search);
    if (detail || params.has("topic")) return;
    const opened = archiveLink.current && params.has("archive");
    archiveLink.current = false;
    if (opened) {
      selectCollection("archived");
      return;
    }
    const search = collection === "archived" ? "?archive=1" : "";
    if (location.search !== search)
      history.replaceState(null, "", location.pathname + search);
  });
  useEffect(() => syncCollection(), [detail, collection]);

  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    // Escape belongs to an open dialog first, such as Nax-AI over a topic.
    if (detail && !document.querySelector("dialog[open]") && event.key === "Escape" && !event.defaultPrevented) closeDetail();
  });

  useEffect(() => {
    const back = () => restorePage(true);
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
      // A brand saved in place is not a new view.
      if (keepPlace.current) {
        keepPlace.current = false;
        return;
      }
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

  /** A run saves and approves drafts on the Overview, so its stages follow it. */
  function observeRun(run: RunView | null) {
    setDraftRun(run);
    const seen = run && JSON.stringify([run.runId, run.version, run.status, run.eligibility]);
    if (seenRun.current !== null && seen !== seenRun.current) setRefresh((n) => n + 1);
    seenRun.current = seen;
  }

  function applyDetail(topic: Topic | null) {
    seenRun.current = null;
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
    setDraftRun(undefined);
    resetDirection();
    resetBriefView();
    setResearchReturn("view");
    setDetailSession((session) => session + 1);
    return true;
  }

  function closeDetail() {
    if (pendingRef.current) return;
    if (!confirmTopicExit()) return;
    leaveDetail();
  }

  function leaveDetail() {
    recoveryToken.current += 1;
    applyDetail(null);
    setDetailMode("view");
    setRenameTitle("");
    setWriteError("");
    setDraftRun(undefined);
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
    if (detail) {
      if (pendingRef.current || !confirmTopicExit()) return;
      leaveDetail();
    }
    if (which !== collection) showCollection(which);
  }

  function showCollection(which: Collection) {
    recoveryToken.current += 1;
    setCollection(which);
    const state = collections[which];
    if (state.status === "idle" || state.status === "error") void load(which);
  }

  /** Show the saved brand choice, also when another topic is open by now. */
  function brandSaved(saved: Topic) {
    // Only the brand comes from this answer. A rename may have finished since.
    const branded = (old: Topic): Topic => {
      const next = { ...old };
      delete next.brandId;
      return saved.brandId === undefined ? next : { ...next, brandId: saved.brandId };
    };
    setCollections((prev) =>
      prev.active.status === "ready"
        ? withCollection(prev, "active", {
            status: "ready",
            rows: prev.active.rows.map((row) => row.id === saved.id ? branded(row) : row),
          })
        : prev,
    );
    const shown = detailTopicRef.current;
    if (shown?.id !== saved.id) return;
    keepPlace.current = true;
    detailTopicRef.current = branded(shown);
    setDetail(detailTopicRef.current);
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
    setDraftBrand(""); setDraftPick(false);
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
      const created = await createTopic({
        title,
        format: draftFormat,
        ...(draftFormat === "Post" ? {} : { style: draftStyle }),
        ...(chosenBrand === "" ? {} : { brandId: chosenBrand }),
      });
      closeDialog();
      setDraftTitle("");
      // The topic is saved either way. Its Overview offers the same choice.
      if (draftPick && chosenBrand !== "") await savePick(created.id, true).catch(() => setPickNote(created.title));
    } catch (cause) {
      if (draftBrand !== "" && cause instanceof Error && cause.cause === 409) {
        setDraftBrand(""); setDraftPick(false);
        setSaveError("That brand was deleted. Choose another one or none.");
        void reloadBrands();
      } else setSaveError(SAVE_TOPIC_ERROR);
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
      saved = await createTopic(input).catch((cause: unknown) => {
        // The brand was deleted after the preview, so the topic starts without one.
        if (input.brandId === undefined || !(cause instanceof Error) || cause.cause !== 409) throw cause;
        const { brandId: _, ...rest } = input;
        return createTopic(rest);
      });
    } catch {
      throw Error(SAVE_TOPIC_ERROR);
    }
    if (dialogSession.current !== session) return;
    closeDialog();
    setNewStudio(null);
    setDraftTitle("");
    if (openTopic(saved)) navigate("research");
  }

  const { brands, reload: reloadBrands } = useBrands(dialogOpen || (detail !== null && detailMode === "view"));
  // A brand deleted since it was chosen counts as no brand.
  const chosenBrand = Array.isArray(brands) && brands.some(({ id }) => id === draftBrand) ? draftBrand : "";
  const current = collections[collection];
  const progress = useProgress(collection==="active" && current.status==="ready" ? current.rows : null, detail ? detailMode : "library", refresh);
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
      <Rail
        current={collection === "active" ? "topics" : "archive"}
        exact={detail === null}
        onCollection={selectCollection}
        disabled={pending !== null}
      />

      <div id="workspace" className="beside-rail">
        <header>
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
            {/* The phone bar has no room for Archive. */}
            <button
              type="button"
              className="secondary phone-only"
              onClick={() => selectCollection(collection === "archived" ? "active" : "archived")}
            >
              {collection === "archived" ? "Show topics" : "Show archive"}
            </button>
          </div>

          {pickNote !== "" && (
            <div className="alert panel" role="alert">
              <p>{pickNote} was created, but Veyra will not draft it yet. Choose it again on its Overview.</p>
              <button type="button" className="secondary" onClick={() => setPickNote("")}>Close</button>
            </div>
          )}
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
          {Array.isArray(brands) && brands.length > 0 && (
            <BrandSelect id="new-topic-brand" brands={brands} value={chosenBrand} disabled={saving} onChange={(id) => { setDraftBrand(id); setDraftPick(false); }} />
          )}
          {chosenBrand !== "" && (
            <label className="topic-pick-new">
              <input type="checkbox" checked={draftPick} disabled={saving} onChange={(event) => setDraftPick(event.target.checked)} />
              Let Veyra draft this once it is created
            </label>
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
              onClick={() => setNewStudio({title: draftTitle.trim(), format: draftFormat, ...(draftFormat === "Post" ? {} : {style: draftStyle}), ...(chosenBrand === "" ? {} : {brandId: chosenBrand})})}>Generate draft</button>
          </div>
          <p className="info">Create topic saves your idea privately. AI drafting requires a separate confirmation.</p>
        </form>
        {dialogOpen && newStudio && <StudioRun input={newStudio} prepareOnOpen onCancel={() => { setNewStudio(null); void reloadBrands(); }} onSaveNewTopic={savePreviewTopic} onStarted={run => {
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
        <div className="beside-rail">
        <main className={"topic-page dialog " + (detailMode === "outputs" ? "outputting" : "mode-" + detailMode)}
          data-role="topic-detail" aria-labelledby="topic-detail-heading">
          <div className="detail">
            <div className="topic-bar">
              <button type="button" aria-label={collection === "archived" ? "Back to Archive" : "Back to Topics"} title="Back to library" onClick={closeDetail} disabled={pending !== null}>
                ← {collection === "archived" ? "Archive" : "Topics"}
              </button>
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
            {detailMode === "view" && <>
              <TopicBrand key={"brand-" + detail.id} topic={detail} brands={brands} archived={collection === "archived"}
                disabled={pending !== null} onReload={reloadBrands} onSaved={brandSaved} />
              {collection === "active" && detail.brandId !== undefined && <TopicPick key={"pick-" + detail.id + detail.brandId} topicId={detail.id} disabled={pending !== null} />}
              <h2 className="topic-heading">Workspace</h2>
              <TopicPipeline key={detail.id} topic={detail} progress={detailProgress} loading={!progress}
                archived={collection === "archived"} disabled={pending !== null} refresh={refresh} run={draftRun}
                onRetry={() => setRefresh((n) => n + 1)} go={navigate} />
            </>}
            {(["research","brief","outputs","generate","studio"] as string[]).includes(detailMode) &&
              <TopicSections topic={detail} go={navigate} disabled={pending !== null}
                current={detailMode === "outputs" ? destination : detailMode as Destination} />}
            {detailMode === "generate" && <Generate key={detail.id} topic={detail} go={navigate} progress={detailProgress}/>}
            {collection === "active" && (detailMode === "view" || detailMode === "studio") && <StudioRun key={`${detail.id}-${detailMode}`} topic={detail}
              prepareOnOpen={detailMode === "studio"} editDetails={() => navigate("outputs")} onDirtyChange={setOutputsDirty} onResearch={() => navigate("research")}
              onRunChange={observeRun}
              onRunUnread={() => setDraftRun((seen) => seen === undefined ? "failed" : seen)}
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
        </div>
      )}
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
