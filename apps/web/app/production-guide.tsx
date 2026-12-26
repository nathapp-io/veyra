import { useEffect, useState } from "react";
import type {
  CutReview,
  NarrationView,
  PreviewView,
  RevisionEntry,
} from "@veyra/contracts";
import type { Storyboard } from "./storyboard";
import type { Go } from "./topic-workspace";

type Progress = {
  preview: PreviewView;
  narration: NarrationView;
  review?: CutReview;
};

async function progress(
  url: string,
  topicId: string,
  revisionId: string,
  signal: AbortSignal,
): Promise<Progress> {
  async function get<T>(route: string): Promise<T> {
    const response = await fetch(url + route, { cache: "no-store", signal });
    if (!response.ok) throw Error();
    const body = await response.json();
    if (body.ret !== 0 || !body.data) throw Error();
    return body.data;
  }
  const [preview, narration] = await Promise.all([
    get<PreviewView>("/previews"),
    get<NarrationView>("/narration"),
  ]);
  if (
    !Array.isArray(preview.visuals) ||
    preview.visuals.length !== 5 ||
    !Array.isArray(preview.selected) ||
    preview.selected.length !== 5 ||
    !Array.isArray(narration.takes)
  )
    throw Error();
  for (const job of [preview.latest, preview.lastReady]) {
    if (job && (job.topicId !== topicId || job.revisionId !== revisionId))
      throw Error();
  }
  const job = preview.lastReady;
  if (!job) return { preview, narration };
  const review = await get<CutReview>(
    "/previews/" + encodeURIComponent(job.id) + "/review",
  );
  if (
    review.jobId !== job.id ||
    review.revisionId !== revisionId ||
    review.topicId !== topicId
  )
    throw Error();
  return { preview, narration, review };
}

export function ProductionGuide({
  entry,
  board,
  go,
}: {
  entry: RevisionEntry;
  board: Storyboard;
  go: Go;
}) {
  const { topicId, id } = entry.revision;
  const url =
    "/api/topics/" +
    encodeURIComponent(topicId) +
    "/outputs/Video/revisions/" +
    encodeURIComponent(id);
  const [data, setData] = useState<Progress | "error" | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    progress(url, topicId, id, signal).then(
      (next) => {
        if (!signal.aborted) setData(next);
      },
      () => {
        if (!signal.aborted) setData("error");
      },
    );
    return () => controller.abort();
  }, [url, topicId, id, attempt]);

  function refresh() {
    setData(null);
    setAttempt((n) => n + 1);
  }
  if (!data)
    return <p role="status">Script approved. Checking production progress…</p>;
  if (data === "error")
    return (
      <div className="studio-files">
        Script approved. Could not check production progress.
        <button className="secondary" onClick={refresh}>
          Retry progress check
        </button>
      </div>
    );

  const { preview, narration, review } = data;
  const documentary = board.style === "Documentary";
  const count = preview.visuals.filter(
    (asset, i) =>
      asset && (!documentary || preview.visualMimes?.[i] === "video/mp4"),
  ).length;
  const missing = board.style !== "Simple" && count < 5;
  const audio = preview.audioId || preview.selected.every(Boolean);
  const continuous = narration.takes
    .filter((t) => t.beat === "Continuous")
    .reverse();
  const ready = continuous.find((t) => t.state === "ready");
  const waiting = continuous.some(
    (t) => t.state === "queued" || t.state === "running",
  );
  const rendering =
    preview.latest?.state === "running" || preview.latest?.state === "queued";
  const approved =
    review?.canExport &&
    review.decision?.status === "Approved" &&
    !review.blockedBy;
  const actions: [string, string, Parameters<Go>[0]][] = [];
  let message: string;
  if (rendering) {
    message =
      "Your preview is " +
      preview.latest?.state +
      ". Check its progress in Preview.";
    actions.push(["Check render", "primary", "preview"]);
  } else if (approved) {
    message =
      "Your finished cut is approved. Download the MP4 and matching captions in Preview.";
    actions.push(["Get video files", "primary", "preview"]);
  } else if (review?.canDecide) {
    message =
      "Watch the rendered cut. Approve it for download or request a change at a specific time.";
    actions.push(["Review cut", "primary", "preview"]);
  } else if (review?.decision?.status === "Changes requested") {
    message = "Read the timestamped feedback before preparing another cut.";
    actions.push(["See feedback", "primary", "preview"]);
  } else {
    if (!audio && ready) {
      message =
        ready.voice +
        " narration is ready at " +
        (ready.speed ?? 100) +
        "%. Listen and check its timing before assigning it to the video.";
      actions.push(["Listen to narration", "primary", "narration"]);
    } else if (!audio && waiting) {
      message =
        "Your narration is queued or running. Check the take before submitting another one.";
      actions.push(["Check narration", "primary", "narration"]);
    } else if (missing) {
      message = documentary
        ? "Assign an MP4 clip to each remaining scene before rendering."
        : "Add a photo or clip to each remaining scene. Then choose the soundtrack and queue a preview.";
    } else {
      message = audio
        ? "Check the soundtrack and queue a preview. Review the finished cut separately."
        : "Choose narration or a WAV, or explicitly select silence in Preview.";
    }
    if (missing)
      actions.push([
        documentary ? "Add MP4 clips" : "Add visuals",
        actions.length ? "secondary" : "primary",
        "media",
      ]);
    if (!audio && !ready && !waiting)
      actions.push([
        "Set up narration",
        actions.length ? "secondary" : "primary",
        "narration",
      ]);
    if (!missing)
      actions.push([
        "Open preview",
        actions.length ? "secondary" : "primary",
        "preview",
      ]);
  }
  return (
    <section
      className="studio-files next-step"
      data-role="production-guide"
      aria-label="Production progress"
    >
      <strong>
        {approved ? "Video approved" : "Script approved"} · Revision{" "}
        {entry.revision.version}
      </strong>
      <h3>Next step</h3>
      <p>{message}</p>
      <div className="outputs-actions">
        {actions.map(([label, style, target]) => (
          <button
            type="button"
            className={style}
            key={target}
            onClick={() => go(target)}
          >
            {label}
          </button>
        ))}
      </div>
      <small>
        {count}/5 {documentary ? "MP4 clips" : "visuals"}
        {board.style === "Simple" ? " (optional)" : ""} ·{" "}
        {audio ? "Audio available" : "No audio assigned"} ·{" "}
        {preview.lastReady ? "Preview available" : "No finished preview"}
      </small>
    </section>
  );
}
