import { useEffect, useRef, useState } from "react";
import type { MotionJob } from "@veyra/contracts";
import { categories, rating, scanClip } from "./motion-quality";
import { profiles } from "./media-view";

type Evaluation = {
  scores: number[];
  reject: boolean;
  scan?: Awaited<ReturnType<typeof scanClip>>;
};
const empty: Evaluation = { scores: [0, 0, 0, 0, 0], reject: false };

export function MotionReview({
  job,
  peers,
  url,
}: {
  job: MotionJob;
  peers: MotionJob[];
  url: string;
}) {
  const [reviews, set] = useState<Record<string, Evaluation>>({});
  const [busy, checking] = useState(false);
  const [error, warn] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    checking(false);
    warn("");
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [job.id]);
  const review = reviews[job.id] ?? empty;
  function update(patch: Partial<Evaluation>) {
    set((old) => ({
      ...old,
      [job.id]: { ...(old[job.id] ?? empty), ...patch },
    }));
  }
  async function check() {
    const controller = new AbortController();
    active.current = controller;
    checking(true);
    warn("");
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const scan = await scanClip(
        url + "/" + encodeURIComponent(job.id) + "/clip",
        controller.signal,
      );
      if (!controller.signal.aborted) update({ scan });
    } catch {
      if (active.current === controller)
        warn(
          "Check incomplete. Verify playback, size and duration, then try again.",
        );
    } finally {
      clearTimeout(timer);
      if (active.current === controller) checking(false);
    }
  }
  const scan = review.scan;
  const flags =
    scan &&
    [
      scan.longest >= 12 &&
        `Little movement for ${(scan.longest / 24).toFixed(2)} s`,
      scan.jumps > 0 && `${scan.jumps} abrupt changes`,
      scan.dark + scan.bright > 0 &&
        `${scan.dark + scan.bright} very dark or bright frames`,
    ].filter(Boolean);
  return (
    <details className="shot-plan">
      <summary>
        Check quality & compare · {rating(review.scores, review.reject)}
      </summary>
      <p>
        Inspect 49 frame samples locally. A quiet shot or a camera move can
        trigger a warning. Check shapes and actions yourself.
      </p>
      <button
        type="button"
        className="secondary"
        disabled={busy}
        onClick={() => void check()}
      >
        {busy ? "Checking frames…" : "Check frames"}
      </button>
      <p role="status">
        {error ||
          (flags
            ? flags.join(" · ") ||
              "No timing or brightness flags in 49 samples."
            : "")}
      </p>
      <p>
        Score from 1 (unusable) to 5 (convincing). These ratings stay in this
        panel until you leave it. They never select a clip.
      </p>
      <div className="motion-scores">
        {categories.map((name, i) => (
          <label key={name}>
            {name}
            <select
              value={review.scores[i]}
              onChange={(e) =>
                update({
                  scores: review.scores.map((s, j) =>
                    i === j ? Number(e.target.value) : s,
                  ),
                })
              }
            >
              <option value={0}>—</option>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <label>
        <input
          type="checkbox"
          checked={review.reject}
          onChange={(e) => update({ reject: e.target.checked })}
        />{" "}
        Reject in comparison · misleading action or broken geometry
      </label>
      <ul>
        {peers.map((p) => {
          const r = reviews[p.id] ?? empty;
          return (
            <li key={p.id}>
              {p.id === job.id ? "Current · " : ""}
              {profiles[p.workflow]} · {p.seed} · {p.id.slice(-6)} ·{" "}
              {rating(r.scores, r.reject)}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
