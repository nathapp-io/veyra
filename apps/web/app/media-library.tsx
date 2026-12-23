import { useEffect, useRef, useState } from "react";
import type {
  MediaAsset,
  MediaImport,
  MediaView,
  Result,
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
type Pending = "" | "load" | "import";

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

  /** Fetch the saved revision's library; true only for a confirmed one. */
  async function fetchLibrary(generation: number): Promise<boolean> {
    try {
      const response = await fetch(libraryUrl, { cache: "no-store" });
      if (generationRef.current !== generation) return false;
      if (!response.ok) throw Error("Media unavailable");
      const body: Result<MediaView> = await response.json();
      if (generationRef.current !== generation) return false;
      if (body.ret !== 0 || !validMediaView(body.data, revisionId)) {
        throw Error("Invalid media response");
      }
      setView(body.data);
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
      await fetchLibrary(generation);
    } finally {
      if (generationRef.current === generation) {
        busyRef.current = false;
        setPending("");
      }
    }
  }

  function chooseFile(next: File | null) {
    setFileError("");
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
  }

  const canImport =
    pending === "" &&
    file !== null &&
    rights.trim() !== "" &&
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
      const base64 = toBase64(await file.arrayBuffer());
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
        if (response.status === 201) {
          const result: Result<MediaAsset> = await response.json();
          if (generationRef.current !== generation) return;
          confirmed = result.ret === 0 && validAsset(result.data);
        }
      } catch {
        if (generationRef.current !== generation) return;
      }
      if (!confirmed) {
        setView(null);
        setPhase("unknown");
        setMessage(UNKNOWN_MESSAGE);
        return;
      }
      setApproved(false);
      setFile(null);
      setRights("");
      setInputKey((key) => key + 1);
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
          {pending === "import" ? "Importing media…" : "Loading media…"}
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
                  <span data-part="name">{asset.name}</span> ·{" "}
                  <span data-part="mime">{asset.mime}</span> ·{" "}
                  <span data-part="size">{asset.size}</span> bytes ·{" "}
                  <span data-part="rights">{asset.rights}</span>
                </li>
              ))}
            </ul>
          )}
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
              <button
                type="button"
                className="secondary"
                data-role="media-refresh"
                disabled={pending !== ""}
                onClick={() => void load()}
              >
                Refresh
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
