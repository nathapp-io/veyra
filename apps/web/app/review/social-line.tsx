import { useEffect, useState } from "react";
import type { RemindersWaiting, Result } from "@veyra/contracts";

const count = (n: number, one: string, many: string) => (n ? [n + " " + (n === 1 ? one : many)] : []);

/** What waits in Social studio, in numbers. Names need the owner key, which this page does not have. */
export function SocialLine({ onWaiting }: { onWaiting: (waiting: boolean) => void }) {
  const [state, setState] = useState<RemindersWaiting | "failed" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch("/api/reminders/waiting", { cache: "no-store", signal: controller.signal });
        const { ret, data }: Result<RemindersWaiting> = await res.json();
        if (!res.ok || ret !== 0 || ![data?.due, data?.drafts, data?.failed].every((n) => Number.isSafeInteger(n) && n >= 0)) throw Error();
        setState(data);
        onWaiting(data.due + data.drafts + data.failed > 0);
      } catch {
        if (!controller.signal.aborted) setState("failed");
      }
    }
    void load();
    window.addEventListener("focus", load);
    return () => {
      controller.abort();
      window.removeEventListener("focus", load);
    };
  }, [onWaiting]);
  if (state === null) return null;
  if (state === "failed") return <p className="info">Social: what waits there could not be read. <a href="/social">Open Social studio</a></p>;
  const parts = [
    ...count(state.due, "post to put out", "posts to put out"),
    ...count(state.drafts, "post draft to check", "post drafts to check"),
    ...count(state.failed, "Post without versions", "Posts without versions"),
  ];
  if (!parts.length) return null;
  return (
    <section className="alert panel" aria-label="Social">
      <p>Social: {parts.join(" · ")}</p>
      <a className="button secondary" href={state.due || state.drafts ? "/social?section=Posts" : "/social?section=Automatic+reminders"}>Open Social studio</a>
    </section>
  );
}
