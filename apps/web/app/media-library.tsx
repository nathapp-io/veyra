import { useToolEntry } from "./use-tool-entry";
import { type Ref, useImperativeHandle, useEffect, useRef, useState } from "react";
import type {
  PreviewBoardScene,
  MediaImport,
  MediaView,
  RenderJob,
  RenderSlots,
  Style,
} from "@veyra/contracts";
import {
  generatedOf,
  isRecord,
  sameKeys,
  validAsset,
  validMediaView,
} from "./media-view";
import { Motion, type MediaGuard } from "./motion";

const MAX_BYTES = 10 * 1024 * 1024;
const MIMES: ReadonlyArray<MediaImport["mime"]> = [
  "image/png",
  "image/jpeg",
  "audio/wav",
  "video/mp4",
];
const SLOT_NAMES = ["Hook", "Setup", "Change", "Result", "Takeaway", "Audio"];
const VISUAL_SLOTS = ["Hook", "Setup", "Change", "Result", "Takeaway"] as const;
const UNKNOWN_MESSAGE =
  "The media library could not be confirmed. Refresh to check what is saved; nothing is sent again automatically.";
const SIZE_MESSAGE = "That file is over 10 MiB. Choose a smaller file.";
const TYPE_MESSAGE = "Choose a PNG, JPEG, WAV or MP4 file.";
const STATE_LABELS: Record<RenderJob["state"], string> = {
  queued: "Queued",
  running: "Running",
  interrupted: "Interrupted",
  prepared: "Prepared",
};
const RENDER_JOB_KEYS = [
  "id",
  "topicId",
  "revisionId",
  "slots",
  "state",
  "progress",
  "receipt",
];
const RENDER_UNKNOWN_MESSAGE =
  "Preparation could not be confirmed. Refresh to check; nothing is queued again automatically.";
const RENDER_GUIDANCE_MESSAGE =
  "Preparation was refused. Check approval for this saved revision, then reload media.";

// Match the API's raw character checks and trimmed Unicode code-point limits.
function nameError(name: string): string {
  if (/[\p{Cc}\p{Cs}/\\]/u.test(name)) {
    return "Rename the file: the file name cannot contain slashes, control characters or invalid Unicode.";
  }
  const length = Array.from(name.trim()).length;
  return length < 1 || length > 120
    ? "Rename the file: the file name must contain 1–120 characters."
    : "";
}

function noteError(note: string): string {
  if (note.includes("\0") || /\p{Cs}/u.test(note)) {
    return "Rights cannot contain NUL or invalid Unicode. Remove those characters.";
  }
  const length = Array.from(note.trim()).length;
  return length < 1 || length > 500
    ? "Rights must contain 1–500 characters."
    : "";
}

function isMime(value: unknown): value is MediaImport["mime"] {
  return MIMES.some((mime) => mime === value);
}

/** Parse a response as exactly `{ret: 0, data}` at the expected status. */
async function readEnvelope(
  response: Response,
  status: number,
): Promise<unknown> {
  if (response.status !== status) throw Error("Unexpected status");
  const body: unknown = await response.json();
  if (!isRecord(body) || !sameKeys(body, ["ret", "data"]) || body.ret !== 0) {
    throw Error("Invalid envelope");
  }
  return body.data;
}

/** Canonical standard padded base64 of the file's bytes, with no prefix. */
function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function isCanonicalUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value,
    )
  );
}

/** The frozen RenderSlots of a confirmed view, or null when incomplete. */
function confirmedSlots(view: MediaView): RenderSlots | null {
  const slots: Record<string, string | null> = { ...view.slots };
  for (const name of VISUAL_SLOTS) {
    if (typeof slots[name] !== "string") return null;
  }
  return {
    Hook: slots.Hook as string,
    Setup: slots.Setup as string,
    Change: slots.Change as string,
    Result: slots.Result as string,
    Takeaway: slots.Takeaway as string,
    Audio: typeof slots.Audio === "string" ? slots.Audio : null,
  };
}

/** The canonical identity of one saved selection: topic, revision, slots. */
function selectionOf(
  topicId: string,
  revisionId: string,
  values: ReadonlyArray<string | null>,
): string {
  return JSON.stringify([topicId, revisionId, values]);
}

function sameSlots(value: unknown, expected: RenderSlots): boolean {
  return (
    isRecord(value) &&
    sameKeys(value, SLOT_NAMES) &&
    SLOT_NAMES.every(
      (name) => value[name] === expected[name as keyof RenderSlots],
    )
  );
}

/** A public job for exactly this topic, revision and frozen selection. */
function validRenderJob(
  value: unknown,
  topicId: string,
  revisionId: string,
  slots: RenderSlots,
): value is RenderJob {
  if (!isRecord(value) || !sameKeys(value, RENDER_JOB_KEYS)) return false;
  if (!isCanonicalUuid(value.id)) return false;
  if (value.topicId !== topicId || value.revisionId !== revisionId) return false;
  if (!sameSlots(value.slots, slots)) return false;
  const state = value.state;
  if (state === "queued") return value.progress === 0 && value.receipt === null;
  if (state === "running" || state === "interrupted") {
    return (
      (value.progress === 0 || value.progress === 50) && value.receipt === null
    );
  }
  if (state !== "prepared") return false;
  const receipt = value.receipt;
  return (
    value.progress === 100 &&
    isRecord(receipt) &&
    sameKeys(receipt, ["version", "jobId"]) &&
    receipt.version === 1 &&
    receipt.jobId === value.id
  );
}

type RenderView =
  | { kind: "idle" }
  | { kind: "job"; job: RenderJob }
  | { kind: "empty" }
  | { kind: "unknown" }
  | { kind: "guidance" };

const RENDER_IDLE: RenderView = { kind: "idle" };

type Phase = "closed" | "ready" | "unknown";
type Pending = "" | "load" | "import" | "assign" | "choice";
type RenderPending = "" | "queue" | "refresh";
const VISUAL_MIMES = ["image/png", "image/jpeg", "video/mp4"];

/** Slots whose confirmed reference is absent, unresolved or mistyped. */
function missingSlots(view: MediaView): string[] {
  const slots: Record<string, string | null> = { ...view.slots };
  return SLOT_NAMES.filter((slot) => {
    const id = slots[slot];
    if (id === null || id === undefined) return slot !== "Audio";
    const found = view.assets.find((asset) => asset.id === id);
    if (found === undefined) return true;
    return slot === "Audio"
      ? found.mime !== "audio/wav"
      : !VISUAL_MIMES.includes(found.mime);
  });
}

/**
 * The private media library of one saved Video revision. It is keyed by topic
 * and revision identity, sends nothing until the creator opens it, and never
 * repeats an import: an unconfirmed write only offers a manual Refresh.
 */
export function MediaLibrary({
  autoOpen = false,
  stageAudio,
  topicId,
  revisionId,
  style,
  scenes,
  needsReview = false,
  archived = false,
  onInputsChanged,
  onMotionWarning,
}: {
  autoOpen?: boolean;
  stageAudio?: Ref<(file: File) => boolean>;
  topicId: string;
  revisionId: string;
  /** The saved board's treatment; motion is offered on Color and Simple. */
  style: Style;
  scenes: PreviewBoardScene[];
  /** Whether the saved brief behind this revision is flagged for review. */
  needsReview?: boolean;
  /** Whether the topic is archived; an archived topic admits no motion. */
  archived?: boolean;
  onMotionWarning?: (message: string) => void;
  /** Notify a sibling preview after a confirmed assignment change. */
  onInputsChanged?: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("closed");
  const [view, setView] = useState<MediaView | null>(null);
  const [pending, setPending] = useState<Pending>("");
  const [message, setMessage] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [rights, setRights] = useState("");
  const [approved, setApproved] = useState(false);
  const [inputKey, setInputKey] = useState(0);
  const [proposed, setProposed] = useState<Record<string, string>>({});
  const [renderView, setRenderView] = useState<RenderView>(RENDER_IDLE);
  const [renderBlocked, setRenderBlocked] = useState(false);
  const [renderPending, setRenderPending] = useState<RenderPending>("");
  // Bumped by a manual Refresh so the motion panel beside the assignments
  // re-reads its own saved attempts without mounting a second time.
  const [motionRefresh, setMotionRefresh] = useState(0);
  // True while a motion choice holds the shared mutation guard: the ordinary
  // assignment controls are withheld for exactly that write.
  const [motionBusy, setMotionBusy] = useState(false);
  // One synchronous guard for every mutation control; the generation ties any
  // response to the identity that issued it. Preparation requests use their own
  // guard so a lookup cannot freeze the library while it is in flight.
  const busyRef = useRef(false);
  const generationRef = useRef(0);
  const renderBusyRef = useRef(false);
  const renderGenerationRef = useRef(0);
  const selectionRef = useRef("");
  // The confirmed saved view the library displays and the generation every
  // view replacement advances. A response based on an older generation never
  // replaces a newer confirmed selection.
  const savedGenerationRef = useRef(0);
  const savedViewRef = useRef<MediaView | null>(null);
  const motionBusyRef = useRef(false);
  const guardRef = useRef<MediaGuard | null>(null);
  if (guardRef.current === null) {
    guardRef.current = {
      view: () => savedViewRef.current,
      generation: () => savedGenerationRef.current,
      mediaBusy: () => busyRef.current,
      beginChoice: () => {
        if (busyRef.current) return false;
        motionBusyRef.current = true;
        setMotionBusy(true);
        return true;
      },
      endChoice: () => {
        motionBusyRef.current = false;
        setMotionBusy(false);
      },
    };
  }
  const guard = guardRef.current;

  useEffect(() => {
    generationRef.current += 1;
    busyRef.current = false;
    renderGenerationRef.current += 1;
    renderBusyRef.current = false;
    selectionRef.current = "";
    savedGenerationRef.current += 1;
    savedViewRef.current = null;
    motionBusyRef.current = false;
    setMotionBusy(false);
    setRenderView(RENDER_IDLE);
    setRenderBlocked(false);
    setRenderPending("");
    return () => {
      generationRef.current += 1;
      busyRef.current = false;
      renderGenerationRef.current += 1;
      renderBusyRef.current = false;
      motionBusyRef.current = false;
    };
  }, [topicId, revisionId]);

  const libraryUrl = `/api/topics/${encodeURIComponent(topicId)}/outputs/Video/revisions/${encodeURIComponent(revisionId)}/media`;
  const renderUrl = `/api/topics/${encodeURIComponent(topicId)}/outputs/Video/revisions/${encodeURIComponent(revisionId)}/render-job`;

  /**
   * Drop the prior preparation display and every response still in flight for
   * an older saved selection. An unresolved ambiguity is not cleared here: only
   * a validated Refresh of the current selection confirms the new one.
   */
  function adoptSelection(next: MediaView) {
    const identity = selectionOf(
      topicId,
      revisionId,
      SLOT_NAMES.map(
        (name) => next.slots[name as keyof MediaView["slots"]] ?? null,
      ),
    );
    if (selectionRef.current === identity) return;
    const changed = selectionRef.current !== "";
    selectionRef.current = identity;
    renderGenerationRef.current += 1;
    renderBusyRef.current = false;
    setRenderView(RENDER_IDLE);
    setRenderPending("");
    if (changed) onInputsChanged?.();
  }

  /** Discard the file input together with its file, rights and approval. */
  function resetForm() {
    setFile(null);
    setFileError("");
    setRights("");
    setApproved(false);
    setInputKey((key) => key + 1);
  }

  /** Replace the confirmed saved view and advance its shared generation. */
  function replaceSavedView(next: MediaView | null) {
    savedGenerationRef.current += 1;
    savedViewRef.current = next;
    setView(next);
  }

  /** Fetch the saved revision's library; true only for a confirmed one. */
  async function fetchLibrary(
    generation: number,
    init: RequestInit = {},
  ): Promise<boolean> {
    const viewGeneration = savedGenerationRef.current;
    try {
      const response = await fetch(libraryUrl, { cache: "no-store", ...init });
      if (generationRef.current !== generation) return false;
      const data = await readEnvelope(response, 200);
      if (generationRef.current !== generation) return false;
      if (!validMediaView(data, revisionId)) {
        throw Error("Invalid media response");
      }
      // A newer confirmed view replaced the one this read started from, so
      // this answer describes an older state and must not overwrite it.
      if (savedGenerationRef.current !== viewGeneration) return false;
      adoptSelection(data);
      replaceSavedView(data);
      setPhase("ready");
      setMessage("");
      return true;
    } catch {
      if (generationRef.current !== generation) return false;
      if (savedGenerationRef.current !== viewGeneration) return false;
      replaceSavedView(null);
      setPhase("unknown");
      setMessage(UNKNOWN_MESSAGE);
      return false;
    }
  }

  async function load() {
    if (busyRef.current) return;
    busyRef.current = true;
    const generation = generationRef.current;
    // A refresh of an already open library is also a refresh of the saved
    // motion attempts beside it; the first read mounts the panel instead.
    const opened = phase === "ready";
    setPending("load");
    try {
      if (await fetchLibrary(generation) && generationRef.current === generation) {
        setProposed({});
        if (opened) setMotionRefresh((key) => key + 1);
      }
    } finally {
      if (generationRef.current === generation) {
        busyRef.current = false;
        setPending("");
      }
    }
  }

  async function assign(slot: string, assetId: string | null) {
    if (busyRef.current || motionBusyRef.current) return;
    busyRef.current = true;
    const generation = generationRef.current;
    setPending("assign");
    try {
      const adopted = await fetchLibrary(generation, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slot, assetId }),
      });
      if (adopted && generationRef.current === generation) {
        setProposed((current) => {
          const next = { ...current };
          delete next[slot];
          return next;
        });
      }
    } finally {
      if (generationRef.current === generation) {
        busyRef.current = false;
        setPending("");
      }
    }
  }

  function chooseFile(next: File | null) {
    setFileError("");
    setApproved(false);
    if (next === null) {
      setFile(null);
      return;
    }
    if (next.size > MAX_BYTES) {
      setFile(null);
      setFileError(SIZE_MESSAGE);
      return;
    }
    if (!isMime(next.type)) {
      setFile(null);
      setFileError(TYPE_MESSAGE);
      return;
    }
    setFile(next);
    setFileError(nameError(next.name));
  }

  const rightsError = noteError(rights);
  const hasDraft = file !== null || rights !== "" || approved || fileError !== "";
  const formRef = useRef<HTMLDivElement>(null);
  useImperativeHandle(stageAudio, () => (audio: File) => {
    if (hasDraft || busyRef.current || motionBusyRef.current) return false;
    chooseFile(audio);
    if (phase !== "ready") void load();
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ block: "center" }));
    return true;
  });
  const canImport =
    phase === "ready" &&
    pending === "" &&
    !motionBusy &&
    file !== null &&
    rightsError === "" &&
    approved &&
    fileError === "";
  const frozen = view === null ? null : confirmedSlots(view);
  const canPrepare =
    phase === "ready" &&
    frozen !== null &&
    pending === "" &&
    !motionBusy &&
    renderPending === "";
  // Queue also needs a complete confirmed selection and no unresolved result.
  const canQueue =
    canPrepare &&
    view !== null &&
    missingSlots(view).length === 0 &&
    !renderBlocked;

  /** Dispatch one preparation request; never repeats a Queue on its own. */
  async function prepare(method: "POST" | "GET") {
    const generation = generationRef.current;
    const renderGeneration = renderGenerationRef.current;
    const stale = () =>
      generationRef.current !== generation ||
      renderGenerationRef.current !== renderGeneration;
    if (view === null || frozen === null) return;
    renderBusyRef.current = true;
    setRenderPending(method === "POST" ? "queue" : "refresh");
    try {
      try {
        const response = await fetch(renderUrl, {
          method,
          ...(method === "POST"
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ slots: frozen }),
              }
            : {}),
          cache: "no-store",
        });
        if (stale()) return;
        if (method === "POST" && response.status === 409) {
          setRenderView({ kind: "guidance" });
          return;
        }
        const data = await readEnvelope(response, 200);
        if (stale()) return;
        if (data === null && method === "GET") {
          setRenderView({ kind: "empty" });
          setRenderBlocked(false);
          return;
        }
        if (!validRenderJob(data, topicId, revisionId, frozen)) {
          throw Error("Invalid render job");
        }
        setRenderView({ kind: "job", job: data });
        setRenderBlocked(false);
      } catch {
        if (stale()) return;
        setRenderView({ kind: "unknown" });
        // Ambiguity withholds Queue whatever the request was: a failed or
        // malformed admission and a failed or malformed lookup both leave the
        // saved selection's preparation unconfirmed until Refresh succeeds.
        setRenderBlocked(true);
      }
    } finally {
      if (!stale()) {
        renderBusyRef.current = false;
        setRenderPending("");
      }
    }
  }

  async function queueRender() {
    if (
      busyRef.current ||
      motionBusyRef.current ||
      renderBusyRef.current ||
      !canQueue
    )
      return;
    await prepare("POST");
  }

  async function refreshRender() {
    if (
      busyRef.current ||
      motionBusyRef.current ||
      renderBusyRef.current ||
      !canPrepare
    )
      return;
    await prepare("GET");
  }

  async function importMedia() {
    if (busyRef.current || motionBusyRef.current || !canImport || file === null)
      return;
    const mime = file.type;
    if (!isMime(mime)) return;
    busyRef.current = true;
    const generation = generationRef.current;
    setPending("import");
    setMessage("");
    try {
      let base64: string;
      try {
        base64 = toBase64(await file.arrayBuffer());
      } catch {
        if (generationRef.current !== generation) return;
        resetForm();
        setFileError("That file could not be read. Choose it again.");
        return;
      }
      if (generationRef.current !== generation) return;
      const body: MediaImport = {
        name: file.name,
        mime,
        base64,
        approved: true,
        rights: rights.trim(),
      };
      let confirmed = false;
      try {
        const response = await fetch(
          `/api/topics/${encodeURIComponent(topicId)}/media`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            cache: "no-store",
          },
        );
        if (generationRef.current !== generation) return;
        const data = await readEnvelope(response, 201);
        if (generationRef.current !== generation) return;
        confirmed = validAsset(data);
      } catch {
        if (generationRef.current !== generation) return;
      }
      if (!confirmed) {
        replaceSavedView(null);
        resetForm();
        setPhase("unknown");
        setMessage(UNKNOWN_MESSAGE);
        return;
      }
      resetForm();
      await fetchLibrary(generation);
    } finally {
      if (generationRef.current === generation) {
        busyRef.current = false;
        setPending("");
      }
    }
  }

  // Assignment controls are withheld while a motion choice holds the shared
  // mutation guard; a manual refresh stays available and is generation-
  // guarded so its older answer can never replace a newer confirmed view.
  const controlPending: Pending =
    pending !== "" ? pending : motionBusy ? "choice" : "";

  const incomplete = view ? VISUAL_SLOTS.filter(name => {
    const id = view.slots[name];
    return !id || (style === "Documentary" &&
      !view.assets.some(asset => asset.id === id && asset.mime === "video/mp4"));
  }) : VISUAL_SLOTS;
  useToolEntry(autoOpen, load);

  return (
    <section
      className="media-library"
      data-role="media-library"
      data-topic-id={topicId}
      data-revision-id={revisionId}
      aria-label="Media library"
    >
      <h5>Media</h5>
      {phase === "closed" && (
        <button
          type="button"
          className="secondary"
          data-role="media-open"
          onClick={() => void load()}
          disabled={pending !== ""}
        >
          Open media
        </button>
      )}
      {pending !== "" && (
        <p className="info" role="status" data-role="media-pending">
          {pending === "import"
            ? "Importing media…"
            : pending === "assign"
              ? "Saving media choice…"
              : "Loading media…"}
        </p>
      )}
      {phase === "unknown" && (
        <div className="alert panel" role="alert" data-role="media-unknown">
          <p>{message}</p>
          <button
            type="button"
            className="secondary"
            data-role="media-refresh"
            onClick={() => void load()}
            disabled={pending !== ""}
          >
            Refresh
          </button>
        </div>
      )}
      {phase === "ready" && view !== null && (
        <>
          {autoOpen && (
            <div className="studio-files next-step">
              <strong>{5 - incomplete.length}/5 {style === "Documentary" ? "MP4 clips" : "visuals"} · {view.slots.Audio ? "WAV assigned" : "No WAV assigned"}</strong>
              <p>{style !== "Simple" && incomplete.length > 0
                ? (style === "Documentary" ? "Import an MP4 clip" : "Import a photo or clip") + " and assign it to " + incomplete[0] + ". Fill all five scenes, then open Preview."
                : "Open Preview, choose your soundtrack and select Queue preview."}</p>
            </div>
          )}
          {view.assets.length === 0 ? (
            <p className="info" data-role="media-empty">
              No media imported yet.
            </p>
          ) : (
            <ul className="media-assets" data-role="media-assets">
              {view.assets.map((asset) => (
                <li key={asset.id} data-role="media-asset">
                  <span data-part="id">{asset.id}</span> ·{" "}
                  <span data-part="name">{asset.name}</span> ·{" "}
                  <span data-part="mime">{asset.mime}</span> ·{" "}
                  <span data-part="size">{asset.size}</span> bytes ·{" "}
                  <span data-part="rights">{asset.rights}</span>
                  {generatedOf(asset) !== null && (
                    <>
                      {" "}
                      ·{" "}
                      <span data-part="generated-label">Generated motion</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          <MediaChecklist
            view={view}
            pending={controlPending}
            proposed={proposed}
            onPropose={(slot, id) =>
              setProposed((current) => ({ ...current, [slot]: id }))
            }
            onAssign={(slot, id) => void assign(slot, id)}
          />
          <Motion
            topicId={topicId}
            revisionId={revisionId}
            view={view}
            style={style}
            scenes={scenes}
            onLeaveWarning={onMotionWarning}
            needsReview={needsReview}
            active={!archived}
            refreshKey={motionRefresh}
            guard={guard}
            mediaPending={pending !== ""}
            onAdoptView={(next, baseline) => {
              if (savedGenerationRef.current !== baseline) return false;
              adoptSelection(next);
              replaceSavedView(next);
              return true;
            }}
            onReloadView={() => fetchLibrary(generationRef.current)}
          />
          <div className="render-job" data-role="render-job">
            <h6>Preparation</h6>
            <div className="outputs-actions">
              <button
                type="button"
                className="primary"
                data-role="render-queue"
                aria-label="Queue saved video"
                disabled={!canQueue}
                onClick={() => void queueRender()}
              >
                Queue
              </button>
              <button
                type="button"
                className="secondary"
                data-role="render-refresh"
                aria-label="Refresh preparation"
                disabled={!canPrepare}
                onClick={() => void refreshRender()}
              >
                Refresh
              </button>
            </div>
            {renderPending !== "" && (
              <p className="info" role="status" data-role="render-pending">
                {renderPending === "queue"
                  ? "Queueing preparation…"
                  : "Refreshing preparation…"}
              </p>
            )}
            {renderView.kind === "job" && (
              <div
                className="info"
                role="status"
                data-role="render-status"
                data-state={renderView.job.state}
                data-progress={String(renderView.job.progress)}
              >
                <p>
                  Saved revision{" "}
                  <span data-part="render-revision">
                    {renderView.job.revisionId}
                  </span>{" "}
                  ·{" "}
                  <span data-part="render-state">
                    {STATE_LABELS[renderView.job.state]}
                  </span>{" "}
                  <span data-part="render-progress">
                    {`${renderView.job.progress}%`}
                  </span>
                </p>
                {renderView.job.state === "prepared" && (
                  <p data-role="render-complete">Preparation complete</p>
                )}
              </div>
            )}
            {renderView.kind === "empty" && (
              <p className="info" role="status" data-role="render-empty">
                No job for this selection
              </p>
            )}
            {renderView.kind === "unknown" && (
              <div
                className="alert panel"
                role="alert"
                data-role="render-unknown"
              >
                <p>{RENDER_UNKNOWN_MESSAGE}</p>
              </div>
            )}
            {renderView.kind === "guidance" && (
              <div
                className="alert panel"
                role="alert"
                data-role="render-guidance"
              >
                <p>{RENDER_GUIDANCE_MESSAGE}</p>
              </div>
            )}
          </div>
        </>
      )}
      {/* Keep the native file input mounted across unrelated GET/PUT errors. */}
      {(phase === "ready" || hasDraft) && (
        <div className="media-import" data-role="media-form" ref={formRef}>
          <label>
            Media file
            <input
              key={inputKey}
              type="file"
              data-role="media-file"
              accept={MIMES.join(",")}
              disabled={pending !== "" || motionBusy}
              onChange={(event) =>
                chooseFile(event.target.files?.[0] ?? null)
              }
            />
          </label>
          {file?.type === "audio/wav" && (
            <div className="info" data-role="media-audio-name">
              <p style={{ overflowWrap: "anywhere" }}>
                {file.name} · After import, assign this file to Audio and select Supplied WAV audio in Preview.
              </p>
              <button type="button" className="secondary" disabled={controlPending !== ""} onClick={resetForm}>
                Discard audio import
              </button>
            </div>
          )}
          {fileError !== "" && (
            <p className="alert" role="alert" data-role="media-error">
              {fileError}
            </p>
          )}
          <label>
            Rights
            <textarea
              data-role="media-rights"
              value={rights}
              disabled={controlPending !== ""}
              onChange={(event) => setRights(event.target.value)}
            />
          </label>
          {rights !== "" && rightsError !== "" && (
            <p className="alert" role="alert" data-role="media-rights-error">
              {rightsError}
            </p>
          )}
          <label className="media-approve">
            <input
              type="checkbox"
              data-role="media-approve"
              checked={approved}
              disabled={controlPending !== ""}
              onChange={(event) => setApproved(event.target.checked)}
            />
            I have permission to use this file
          </label>
          <div className="outputs-actions">
            <button
              type="button"
              className="primary"
              data-role="media-import"
              disabled={!canImport}
              onClick={() => void importMedia()}
            >
              Import
            </button>
            {phase === "ready" && (
              <button
                type="button"
                className="secondary"
                data-role="media-refresh"
                disabled={pending !== ""}
                onClick={() => void load()}
              >
                Refresh
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function MediaChecklist({
  view,
  pending,
  proposed,
  onPropose,
  onAssign,
}: {
  view: MediaView;
  pending: Pending;
  proposed: Record<string, string>;
  onPropose: (slot: string, id: string) => void;
  onAssign: (slot: string, id: string | null) => void;
}) {
  const missing = missingSlots(view);
  const slots: Record<string, string | null> = { ...view.slots };
  return (
    <div className="media-slots" data-role="media-slots">
      {pending === "assign" || pending === "choice" ? (
        <p className="info" data-role="media-readiness-pending">
          {pending === "choice"
            ? "Media readiness is withheld while the motion choice is saved."
            : "Media readiness is withheld while the choice is saved."}
        </p>
      ) : missing.length === 0 ? (
        <p className="info" role="status" data-role="media-ready">
          Media ready
        </p>
      ) : (
        <div className="alert" role="alert" data-role="media-missing">
          <p>Media is not ready. Missing:</p>
          <ul>
            {missing.map((slot) => (
              <li key={slot} data-role="media-missing-slot" data-slot={slot}>
                {slot}
              </li>
            ))}
          </ul>
        </div>
      )}
      {SLOT_NAMES.map((slot) => {
        const audio = slot === "Audio";
        const candidates = view.assets.filter((asset) =>
          audio ? asset.mime === "audio/wav" : VISUAL_MIMES.includes(asset.mime),
        );
        const confirmed = slots[slot] ?? "";
        const value =
          proposed[slot] ??
          (candidates.some((asset) => asset.id === confirmed) ? confirmed : "");
        // A generated clip is never a generic choice for another beat; the
        // slot that already displays one keeps it as its own option.
        const options = candidates.filter(
          (asset) => generatedOf(asset) === null || asset.id === value,
        );
        return (
          <div className="media-slot" data-role="media-slot" data-slot={slot} key={slot}>
            <label>
              {slot}
              {audio ? " (optional)" : ""}
              <select
                data-role="media-select"
                aria-label={`${slot} asset`}
                value={value}
                disabled={pending !== ""}
                onChange={(event) => onPropose(slot, event.target.value)}
              >
                <option value="">No choice</option>
                {options.map((asset) => (
                  <option key={asset.id} value={asset.id}>
                    {asset.name} ({asset.mime}) · {asset.size} bytes · {asset.id} · {asset.rights}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="primary"
              data-role="media-confirm"
              aria-label={`Confirm ${slot} selection`}
              disabled={pending !== "" || value === ""}
              onClick={() => onAssign(slot, value)}
            >
              Confirm
            </button>
            <button
              type="button"
              className="secondary"
              data-role="media-clear"
              aria-label={`Clear ${slot} selection`}
              disabled={pending !== ""}
              onClick={() => onAssign(slot, null)}
            >
              Clear
            </button>
          </div>
        );
      })}
    </div>
  );
}
