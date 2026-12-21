"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Format, Result, Style, Topic } from "@veyra/contracts";

type Collection = "active" | "archived";
type FormatFilter = "All topics" | Format;
type SortOrder = "Newest first" | "Oldest first" | "Title A–Z";
type ViewMode = "grid" | "list";
type LoadState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; rows: Topic[] };

const FORMAT_FILTERS: FormatFilter[] = ["All topics", "Post", "Video", "Both"];
const SORT_ORDERS: SortOrder[] = ["Newest first", "Oldest first", "Title A–Z"];
const FORMATS: Format[] = ["Post", "Video", "Both"];
const STYLES: Style[] = ["Color", "Simple", "Documentary"];

/**
 * Reads one topic collection. The active backlog and the archive are disjoint,
 * so the selected collection decides the query and nothing else.
 */
async function topics<T>(
  init?: RequestInit,
  collection: Collection = "active",
): Promise<T> {
  const res = await fetch(
    collection === "archived" ? "/api/topics?archived=true" : "/api/topics",
    init,
  );
  if (!res.ok) throw Error("Topic request failed");
  const body: Result<T> = await res.json();
  if (body.ret !== 0) throw Error("Invalid topic");
  return body.data;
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
  const [draftTitle, setDraftTitle] = useState("");
  const [draftFormat, setDraftFormat] = useState<Format>("Post");
  const [draftStyle, setDraftStyle] = useState<Style>("Color");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const requests = useRef<Record<Collection, number>>({
    active: 0,
    archived: 0,
  });
  const dialogRef = useRef<HTMLDialogElement>(null);

  const load = useCallback(async (which: Collection) => {
    const token = requests.current[which] + 1;
    requests.current[which] = token;
    setCollections((prev) => withCollection(prev, which, { status: "loading" }));
    try {
      const rows = await topics<Topic[]>(undefined, which);
      // A response belongs to the collection it asked for; a later request for
      // the same collection supersedes it.
      if (requests.current[which] !== token) return;
      setCollections((prev) =>
        withCollection(prev, which, { status: "ready", rows }),
      );
    } catch {
      if (requests.current[which] !== token) return;
      setCollections((prev) => withCollection(prev, which, { status: "error" }));
    }
  }, []);

  useEffect(() => {
    void load("active");
  }, [load]);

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

  function selectCollection(which: Collection) {
    setDrawerOpen(false);
    if (which === collection) return;
    setCollection(which);
    const state = collections[which];
    if (state.status === "idle" || state.status === "error") void load(which);
  }

  function openDialog() {
    setDraftTitle("");
    setDraftFormat("Post");
    setDraftStyle("Color");
    setSaveError("");
    setDialogOpen(true);
  }

  async function create() {
    const title = draftTitle.trim();
    if (title === "" || saving) return;
    setSaving(true);
    setSaveError("");
    try {
      const saved = await topics<Topic>({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          format: draftFormat,
          ...(draftFormat === "Post" ? {} : { style: draftStyle }),
        }),
      });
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
      setDialogOpen(false);
      setDraftTitle("");
    } catch {
      setSaveError("Could not save this topic. Check the API and try again.");
    } finally {
      setSaving(false);
    }
  }

  const current = collections[collection];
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
    <div className="studio">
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
                <span className="muted">of {rows.length} topics</span>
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
              {visible.map((topic, index) => (
                <TopicCard key={topic.id} topic={topic} seed={index} />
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
        onCancel={() => setDialogOpen(false)}
        onClose={() => setDialogOpen(false)}
      >
        <form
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
              onChange={(event) => setDraftTitle(event.target.value)}
              maxLength={160}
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
              onClick={() => setDialogOpen(false)}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="primary"
              disabled={saving || draftTitle.trim() === ""}
            >
              {saving ? "Creating…" : "Create topic"}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}

function TopicCard({ topic, seed }: { topic: Topic; seed: number }) {
  return (
    <article className="card" data-topic-id={topic.id}>
      <div className="art" aria-hidden="true">
        <Cover seed={seed} />
      </div>
      <div className="body">
        <h2 data-part="title">{topic.title}</h2>
        <p className="info" data-part="meta">
          {topic.format}
          {topic.style === undefined ? "" : ` · ${topic.style}`}
        </p>
      </div>
    </article>
  );
}

/** Neutral illustrated cover for a topic without media. */
function Cover({ seed }: { seed: number }) {
  const shift = (seed % 3) * 26;
  return (
    <svg viewBox="0 0 320 143" preserveAspectRatio="xMidYMid slice" role="presentation">
      <rect width="320" height="143" fill="#22233f" />
      <circle cx={78 + shift} cy="54" r="33" fill="#3a3767" />
      <rect x={128 + shift} y="30" width="150" height="16" rx="8" fill="#31325a" />
      <rect x={128 + shift} y="58" width="104" height="12" rx="6" fill="#2b2c52" />
      <rect x={128 + shift} y="82" width="132" height="12" rx="6" fill="#2b2c52" />
      <path d="M0 143 L92 96 L178 143 Z" fill="#303158" />
      <path d="M130 143 L232 86 L320 143 Z" fill="#2a2b4f" />
    </svg>
  );
}
