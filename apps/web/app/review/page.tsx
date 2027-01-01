"use client";
import { useEffect, useRef, useState } from "react";
import type { Result, Topic, TopicProgress } from "@veyra/contracts";
import { endLabel } from "../brands/automatic-work";
import { validProgress } from "../progress-row";
import { stopAll, useAutomation } from "../use-automation";
import { useNotices } from "../use-notices";
import { useBrands } from "../use-brands";
import { SocialLine } from "./social-line";
import { readSkips, writeSkips } from "./skips";
import { TelegramLine } from "./telegram-line";
import { groups, waiting, type Waiting } from "./waiting";

type List = { items: Waiting[]; unread: number };

async function read<T>(path: string, signal: AbortSignal): Promise<T[]> {
  const res = await fetch("/api/" + path, { signal, cache: "no-store" });
  if (!res.ok) throw Error();
  const body: Result<T[]> = await res.json();
  if (body.ret !== 0 || !Array.isArray(body.data)) throw Error();
  return body.data;
}
async function load(signal: AbortSignal): Promise<List> {
  // Topics second, so one archived in between is simply gone from both.
  const progress = await read<TopicProgress>("topic-progress", signal);
  const topics = await read<Topic>("topics", signal);
  const rows = new Map(progress.filter(validProgress).map((row) => [row.id, row]));
  // A topic without a readable row may be waiting, so it is never left out silently.
  return { items: waiting(topics, rows), unread: topics.filter(({ id }) => !rows.has(id)).length };
}

export default function ReviewPage() {
  const [list, setList] = useState<List | "failed" | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  /** False once the browser refused to keep a skip. This page then holds them. */
  const [kept, setKept] = useState(true);
  const keeping = useRef(true);
  const [attempt, setAttempt] = useState(0);
  const { automation, reload: reloadAutomation, apply } = useAutomation();
  const rowsOn = Array.isArray(automation) ? automation : [];
  const telegram = useNotices();
  const { brands } = useBrands(rowsOn.length > 0);
  const [social, setSocial] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopNote, setStopNote] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const rows = useRef(new Map<string, HTMLAnchorElement>());
  /** The row to focus once a skip or a return was drawn. Null is the heading. */
  const focus = useRef<string | null>(undefined);
  /** Focus was on this page just before a new list was drawn. */
  const inside = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let latest = 0;
    async function refresh() {
      const turn = ++latest;
      const next = await load(signal).catch(() => "failed" as const);
      if (signal.aborted || turn !== latest) return;
      inside.current = !!document.activeElement?.closest(".review-page");
      setList(next);
      if (next === "failed" || !keeping.current) return;
      const stored = readSkips();
      // Forget rows that are gone, but only after a complete read.
      const current = next.unread ? stored : stored.filter((key) => next.items.some((item) => item.key === key));
      if (current.length !== stored.length) writeSkips(current);
      setSkipped(current);
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [attempt]);

  // A new list can remove the row or the button that had focus.
  useEffect(() => {
    if (inside.current && document.activeElement === document.body) heading.current?.focus();
    inside.current = false;
  }, [list]);

  useEffect(() => {
    if (focus.current === undefined) return;
    const target = focus.current === null ? undefined : rows.current.get(focus.current);
    (target ?? heading.current)?.focus();
    focus.current = undefined;
  }, [skipped]);

  const items = list && list !== "failed" ? list.items : [];
  const open = items.filter(({ key }) => !skipped.includes(key));
  const aside = items.filter(({ key }) => skipped.includes(key));

  function move(item: Waiting, skip: boolean) {
    const from = skip ? open : aside;
    const at = from.indexOf(item);
    focus.current = (from[at + 1] ?? from[at - 1])?.key ?? null;
    // Another tab may have written since, so start from what is stored now.
    const known = (keeping.current ? readSkips() : skipped).filter((key) => key !== item.key);
    const next = skip ? [...known, item.key] : known;
    keeping.current = writeSkips(next);
    setKept(keeping.current);
    setSkipped(next);
  }

  async function stop() {
    if (stopping) return;
    setStopping(true);
    setStopNote("");
    try {
      apply(await stopAll());
      setStopNote("All automatic work stopped. Finished drafts stay.");
      heading.current?.focus();
      setAttempt((n) => n + 1);
    } catch {
      setStopNote("Automatic work was not stopped. Try again.");
      void reloadAutomation();
    } finally {
      setStopping(false);
    }
  }
  const nameOf = (id: string) => (Array.isArray(brands) && brands.find((brand) => brand.id === id)?.name) || "a brand";
  /** Consents that need the creator: paused, or over within three days. */
  const notices = rowsOn.flatMap(({ brandId, state, until }) => {
    const left = Date.parse(until + "T16:00:00Z") - Date.now();
    return state === "paused" ? [{ brandId, text: `Automatic work for ${nameOf(brandId)} is paused.`, action: "Open Brands" }]
      : state === "on" && left < 3 * 86_400_000 ? [{ brandId, text: `Automatic work for ${nameOf(brandId)} ends on ${endLabel(until)}.`, action: "Renew or let it end" }] : [];
  });

  const row = (item: Waiting, skip: boolean) => (
    <li key={item.key} className="panel">
      <div>
        <h3>{item.title}</h3>
        <p>{item.text}</p>
        {item.auto && <p className="info">Prepared by Veyra</p>}
      </div>
      <div className="review-actions">
        <a
          className="button primary"
          href={item.href}
          aria-label={`${item.action}: ${item.title}`}
          ref={(el) => {
            if (el) rows.current.set(item.key, el);
            else rows.current.delete(item.key);
          }}
        >
          {item.action}
        </a>
        <button
          type="button"
          className="secondary"
          aria-label={`${skip ? "Skip for now" : "Bring back"}: ${item.title}, ${item.text}`}
          onClick={() => move(item, skip)}
        >
          {skip ? "Skip for now" : "Bring back"}
        </button>
      </div>
    </li>
  );

  return (
    <main className="review-page">
      <div className="heading">
        <h1 ref={heading} tabIndex={-1}>
          Review
        </h1>
        {list !== null && list !== "failed" && (
          <p className="count-line">
            <span className="count">{open.length}</span>
            <span className="muted">waiting for you</span>
          </p>
        )}
      </div>
      {stopNote !== "" && <p role="status">{stopNote}</p>}
      {automation === "failed" && (
        <div className="alert panel" role="alert">
          <p>Automatic work could not be checked, so it may be on.</p>
          <button type="button" className="secondary" onClick={() => void reloadAutomation()}>Check again</button>
        </div>
      )}
      {(automation === "failed" || rowsOn.length > 0) && (
        <button type="button" className="secondary stop-all" onClick={() => void stop()}>Stop all automatic work</button>
      )}
      {notices.map((notice) => (
        <div key={notice.brandId} className="alert panel">
          <p>{notice.text}</p>
          <a className="button secondary" href="/brands">{notice.action}</a>
        </div>
      ))}
      <SocialLine onWaiting={setSocial} />
      {!kept && (
        <p role="status" className="info">
          This browser cannot keep skipped rows. They come back when you close this page.
        </p>
      )}
      {list === null ? (
        <p className="info">Checking your topics…</p>
      ) : list === "failed" ? (
        <div className="alert panel" role="alert">
          <p>The list could not be read, so something may be waiting.</p>
          <button type="button" className="secondary" onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </button>
        </div>
      ) : (
        <>
          {list.unread > 0 && (
            <div className="alert panel" role="alert">
              <p>{list.unread === 1 ? "1 topic" : list.unread + " topics"} could not be checked and may be waiting.</p>
              <button type="button" className="secondary" onClick={() => setAttempt((n) => n + 1)}>
                Retry
              </button>
            </div>
          )}
          {open.length === 0 && list.unread === 0 && (
            <p className="empty panel">
              {aside.length || social ? "Nothing else is waiting for you." : "Nothing is waiting for you."} <a href="/">Go to Topics</a>
            </p>
          )}
          {groups.map((group) => {
            const own = open.filter((item) => item.group === group);
            return (
              own.length > 0 && (
                <section key={group} aria-label={group}>
                  <h2>
                    {group} <span className="muted">{own.length}</span>
                  </h2>
                  <ul className="review-list">{own.map((item) => row(item, true))}</ul>
                </section>
              )
            );
          })}
          {aside.length > 0 && (
            <details>
              <summary>Skipped · {aside.length}</summary>
              <ul className="review-list">{aside.map((item) => row(item, false))}</ul>
            </details>
          )}
        </>
      )}
      <TelegramLine {...telegram} />
    </main>
  );
}
