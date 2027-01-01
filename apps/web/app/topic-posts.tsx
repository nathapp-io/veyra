"use client";
import { useCallback, useEffect, useState } from "react";
import type { Result, TopicReminders } from "@veyra/contracts";

async function ask(topicId: string, skipped?: boolean): Promise<TopicReminders> {
  const res = await fetch("/api/topics/" + encodeURIComponent(topicId) + "/reminders", { cache: "no-store",
    ...(skipped === undefined ? {} : { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skipped }) }) });
  if (!res.ok) throw Error();
  const { ret, data }: Result<TopicReminders> = await res.json();
  if (ret !== 0 || !data || !Number.isSafeInteger(data.accounts) || typeof data.skipped !== "boolean" || ![null, "waiting", "sent"].includes(data.state)) throw Error();
  return data;
}

/** Says what an approval of this Post leads to, with the one way out. Silent while that is nothing. */
export function TopicPosts({ topicId, status, approved }: { topicId: string; /** Read again when the Post's review moves on. */ status: string; approved: boolean }) {
  const [state, setState] = useState<TopicReminders | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => ask(topicId).catch(() => null), [topicId]);
  useEffect(() => {
    let current = true;
    void load().then((next) => { if (current) setState(next); });
    return () => { current = false; };
  }, [load, status]);
  if (!state || state.state === "sent" || !state.accounts || (approved && !state.state)) return note ? <p role="status">{note}</p> : null;

  async function skip(skipped: boolean) {
    if (saving) return;
    setSaving(true);
    setNote("");
    try {
      setState(await ask(topicId, skipped));
    } catch {
      setNote("This was not changed. Veyra may have started already.");
      setState(await load());
    } finally {
      setSaving(false);
    }
  }
  const accounts = state.accounts === 1 ? "1 account" : state.accounts + " accounts";
  return (
    <div className="topic-posts" role="group" aria-label="Posts for Social">
      <p className="info">
        {state.skipped ? "Veyra leaves this Post out of Social." : state.state === "waiting" ? `Veyra prepares posts for ${accounts} about five minutes after the approval.` : `Veyra prepares posts for ${accounts} after you approve.`}
      </p>
      <button type="button" className="secondary" aria-disabled={saving} onClick={() => void skip(!state.skipped)}>
        {state.skipped ? "Prepare posts after all" : "Not this one"}
      </button>
      {note && <p role="status">{note}</p>}
    </div>
  );
}
