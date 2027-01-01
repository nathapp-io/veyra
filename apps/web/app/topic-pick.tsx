"use client";
import { useEffect, useRef, useState } from "react";
import type { PickWait, TopicPick as Pick } from "@veyra/contracts";
import { readPick, savePick } from "./use-automation";

const waiting: Record<PickWait, string> = {
  off: "Automatic work is off for this brand, so nothing starts yet.",
  paused: "Automatic work is paused for this brand.",
  ended: "Automatic work for this brand has ended.",
  source: "It needs a source with a claim before Veyra can draft it.",
  limit: "Today's drafts are used up. It can start tomorrow.",
  full: "Five automatic drafts are not saved yet. It starts once one is saved or stopped.",
  turn: "It is in line. Veyra looks for work about once a minute.",
};

/** Whether Veyra may draft this topic by itself. A choice saves at once. */
export function TopicPick({ topicId, disabled }: { topicId: string; disabled: boolean }) {
  const [pick, setPick] = useState<Pick | "failed" | null>(null);
  const [saving, setSaving] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const turn = useRef(0);
  const busy = useRef(false);
  const box = useRef<HTMLInputElement>(null);
  const read = async () => {
    const mine = ++turn.current;
    const next = await readPick(topicId).catch(() => "failed" as const);
    if (mine === turn.current) setPick(next);
  };
  useEffect(() => {
    void read();
    // A read during a save could overtake its answer.
    const again = () => { if (!busy.current) void read(); };
    window.addEventListener("focus", again);
    return () => { turn.current++; window.removeEventListener("focus", again); };
  }, [topicId]);
  async function choose(picked: boolean) {
    const mine = ++turn.current;
    busy.current = true;
    setSaving(picked);
    setError("");
    try {
      const next = await savePick(topicId, picked);
      if (mine === turn.current) setPick(next);
    } catch {
      if (mine === turn.current) { setError("That was not saved. Try again."); void read(); }
    } finally {
      busy.current = false;
      setSaving(null);
    }
  }
  // The box is disabled while it saves, which drops keyboard focus.
  const was = useRef(false);
  useEffect(() => {
    if (was.current && saving === null && document.activeElement === document.body) box.current?.focus();
    was.current = saving !== null;
  }, [saving]);

  if (pick === null) return null;
  if (pick === "failed")
    return <p className="info">Could not check automatic drafting. <button type="button" className="secondary" onClick={() => void read()}>Retry automatic drafting</button></p>;
  if (!pick.available) return null;
  return (
    <div className="topic-pick">
      <label>
        <input ref={box} type="checkbox" checked={saving ?? pick.picked} disabled={disabled || saving !== null} aria-describedby="topic-pick-hint" onChange={(event) => void choose(event.target.checked)} />
        Let Veyra draft this
      </label>
      <p className="info" id="topic-pick-hint">
        {saving !== null ? "Saving…" : pick.waits ? waiting[pick.waits] : "Veyra starts the draft by itself and stops at its example."}
        {(pick.waits === "off" || pick.waits === "paused" || pick.waits === "ended") && <> <a href="/brands">Open Brands</a></>}
      </p>
      {error !== "" && <p role="alert">{error}</p>}
    </div>
  );
}
