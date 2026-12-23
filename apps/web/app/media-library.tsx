import { useEffect, useRef, useState } from "react";
import type {
  MediaAsset,
  MediaImport,
  MediaView,
} from "@veyra/contracts";

const MAX_BYTES = 10 * 1024 * 1024;
const MIMES: ReadonlyArray<MediaImport["mime"]> = [
  "image/png",
  "image/jpeg",
  "audio/wav",
  "video/mp4",
];
const SLOT_NAMES = ["Hook", "Setup", "Change", "Result", "Takeaway", "Audio"];
const UNKNOWN_MESSAGE =
  "The media library could not be confirmed. Refresh to check what is saved; nothing is sent again automatically.";
const SIZE_MESSAGE = "That file is over 10 MiB. Choose a smaller file.";
const TYPE_MESSAGE = "Choose a PNG, JPEG, WAV or MP4 file.";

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(value).sort().join(",");
  return actual === [...keys].sort().join(",");
}

function isMime(value: unknown): value is MediaImport["mime"] {
  return MIMES.some((mime) => mime === value);
}

function validAsset(value: unknown): value is MediaAsset {
  return (
    isRecord(value) &&
    sameKeys(value, ["id", "name", "mime", "size", "rights"]) &&
    typeof value.id === "string" &&
    value.id !== "" &&
    typeof value.name === "string" &&
    isMime(value.mime) &&
    typeof value.size === "number" &&
    Number.isInteger(value.size) &&
    value.size >= 0 &&
    typeof value.rights === "string"
  );
}

/** A complete MediaView for exactly the requested saved revision. */
function validMediaView(value: unknown, revisionId: string): value is MediaView {
  if (!isRecord(value) || !sameKeys(value, ["revisionId", "assets", "slots"])) {
    return false;
  }
  if (value.revisionId !== revisionId) return false;
  if (!Array.isArray(value.assets) || !value.assets.every(validAsset)) {
    return false;
  }
  const ids = value.assets.map((asset) => (asset as MediaAsset).id);
  if (new Set(ids).size !== ids.length) return false;
  const slots = value.slots;
  return (
    isRecord(slots) &&
    sameKeys(slots, SLOT_NAMES) &&
    SLOT_NAMES.every((name) => slots[name] === null || typeof slots[name] === "string")
  );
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

type Phase = "closed" | "ready" | "unknown";
type Pending = "" | "load" | "import" | "assign";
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
  topicId,
  revisionId,
}: {
  topicId: string;
  revisionId: string;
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
  // One synchronous guard for every mutation control; the generation ties any
  // response to the identity that issued it.
  const busyRef = useRef(false);
  const generationRef = useRef(0);

  useEffect(() => {
    generationRef.current += 1;
    busyRef.current = false;
    return () => {
      generationRef.current += 1;
      busyRef.current = false;
    };
  }, [topicId, revisionId]);

  const libraryUrl = `/api/topics/${encodeURIComponent(topicId)}/outputs/Video/revisions/${encodeURIComponent(revisionId)}/media`;

  /** Discard the file input together with its file, rights and approval. */
  function resetForm() {
    setFile(null);
    setFileError("");
    setRights("");
    setApproved(false);
    setInputKey((key) => key + 1);
  }

  /** Fetch the saved revision's library; true only for a confirmed one. */
  async function fetchLibrary(
    generation: number,
    init: RequestInit = {},
  ): Promise<boolean> {
    try {
      const response = await fetch(libraryUrl, { cache: "no-store", ...init });
      if (generationRef.current !== generation) return false;
      const data = await readEnvelope(response, 200);
      if (generationRef.current !== generation) return false;
      if (!validMediaView(data, revisionId)) {
        throw Error("Invalid media response");
      }
      setView(data);
      setPhase("ready");
      setMessage("");
      return true;
    } catch {
      if (generationRef.current !== generation) return false;
      setView(null);
      setPhase("unknown");
      setMessage(UNKNOWN_MESSAGE);
      return false;
    }
  }

  async function load() {
    if (busyRef.current) return;
    busyRef.current = true;
    const generation = generationRef.current;
    setPending("load");
    try {
      if (await fetchLibrary(generation) && generationRef.current === generation) {
        setProposed({});
      }
    } finally {
      if (generationRef.current === generation) {
        busyRef.current = false;
        setPending("");
      }
    }
  }

  async function assign(slot: string, assetId: string | null) {
    if (busyRef.current) return;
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
  const canImport =
    phase === "ready" &&
    pending === "" &&
    file !== null &&
    rightsError === "" &&
    approved &&
    fileError === "";

  async function importMedia() {
    if (busyRef.current || !canImport || file === null) return;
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
        setView(null);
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
                </li>
              ))}
            </ul>
          )}
          <MediaChecklist
            view={view}
            pending={pending}
            proposed={proposed}
            onPropose={(slot, id) =>
              setProposed((current) => ({ ...current, [slot]: id }))
            }
            onAssign={(slot, id) => void assign(slot, id)}
          />
        </>
      )}
      {/* Keep the native file input mounted across unrelated GET/PUT errors. */}
      {(phase === "ready" || hasDraft) && (
        <div className="media-import" data-role="media-form">
          <label>
            Media file
            <input
              key={inputKey}
              type="file"
              data-role="media-file"
              accept={MIMES.join(",")}
              disabled={pending !== ""}
              onChange={(event) =>
                chooseFile(event.target.files?.[0] ?? null)
              }
            />
          </label>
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
              disabled={pending !== ""}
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
              disabled={pending !== ""}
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
      {pending === "assign" ? (
        <p className="info" data-role="media-readiness-pending">
          Media readiness is withheld while the choice is saved.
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
        const options = view.assets.filter((asset) =>
          audio ? asset.mime === "audio/wav" : VISUAL_MIMES.includes(asset.mime),
        );
        const confirmed = slots[slot] ?? "";
        const value =
          proposed[slot] ??
          (options.some((asset) => asset.id === confirmed) ? confirmed : "");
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
