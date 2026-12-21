"use client";
import { useState, useEffect } from "react";
import type { Format, Style, Topic, Result } from "@veyra/contracts";

async function topics<T>(init?: RequestInit): Promise<T> {
  const res = await fetch("/api/topics", init);
  if (!res.ok) throw Error("Topic request failed");
  const body: Result<T> = await res.json();
  if (body.ret !== 0) throw Error("Invalid topic");
  return body.data;
}

export default function Studio() {
  const [items, setItems] = useState<Topic[]>([]);
  const [title, setTitle] = useState("");
  const [format, setFormat] = useState<Format>("Post");
  const [style, setStyle] = useState<Style>("Color");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    topics<Topic[]>()
      .then((rows) => {
        if (active) setItems(rows);
      })
      .catch(() => {
        if (active)
          setError("Could not load topics. Check the API and refresh.");
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, []);
  async function add() {
    setError("");
    setBusy(true);
    try {
      const item = await topics<Topic>({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          format,
          style: format === "Post" ? undefined : style,
        }),
      });
      setItems((prev) => [item, ...prev]);
      setTitle("");
    } catch {
      setError("Could not save this topic. Check the API and try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main>
      <header>
        <strong>
          <img src="/icon.svg" width="38" height="38" alt="" />
          Veyra
        </strong>
        <span>Local studio</span>
      </header>
      <section>
        <div className="intro">
          <small>01 / IDEAS</small>
          <h1>
            Topic studio<span>.</span>
          </h1>
          <p>Start with a question, a story or a useful tip.</p>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <label htmlFor="title">New topic</label>
          <input
            id="title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={160}
            placeholder="What do you want to explore?"
            disabled={busy}
            required
          />
          <div className="controls">
            <fieldset>
              <legend>Format</legend>
              {(["Post", "Video", "Both"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  aria-pressed={format === f}
                  onClick={() => setFormat(f)}
                >
                  {f}
                </button>
              ))}
            </fieldset>
            {format !== "Post" && (
              <label>
                Video style
                <select
                  value={style}
                  onChange={(e) => setStyle(e.target.value as Style)}
                >
                  {["Color", "Simple", "Documentary"].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
            )}
            <button className="add" disabled={!title.trim() || busy}>
              ＋ Add topic
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </form>
        <h2>
          Backlog <small>{items.length}</small>
        </h2>
        <div aria-live="polite">
          {items.length === 0 && !error && (
            <p>{busy ? "Loading…" : "Your first topic will appear here."}</p>
          )}
          {items.map((item) => (
            <article key={item.id}>
              <b>{item.title}</b>
              <span>
                {item.format}
                {item.style && " · " + item.style}
              </span>
            </article>
          ))}
        </div>
        <footer>
          Demo topics clear on API restart; configured PostgreSQL storage
          preserves topics.
        </footer>
      </section>
    </main>
  );
}
