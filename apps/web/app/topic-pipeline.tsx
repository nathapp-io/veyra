import { useEffect, useState } from "react";
import type {
  CutReview,
  NarrationView,
  PreviewView,
  Research,
  RevisionView,
  RunView,
  Topic,
  TopicProgress,
} from "@veyra/contracts";
import {
  stages,
  type Facts,
  type Production,
  type VideoFacts,
} from "./pipeline";
import { decodeStoryboard } from "./storyboard";
import { sectionsFor, type Go } from "./topic-workspace";

async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { cache: "no-store", signal });
  if (!response.ok) throw Error("Read failed");
  const body = await response.json();
  if (body.ret !== 0 || !body.data) throw Error("Bad response");
  return body.data;
}

async function readResearch(base: string, signal: AbortSignal) {
  const { sources, claims } = await read<Research>(base + "/research", signal);
  if (!Array.isArray(sources) || !Array.isArray(claims)) throw Error();
  return {
    sources: sources.length,
    verified: claims.filter((c) => c.status === "verified").length,
  };
}

/** The last cut's decision. An approval counts only while it can be exported. */
async function readDecision(
  url: string,
  preview: PreviewView,
  revisionId: string,
  signal: AbortSignal,
): Promise<Production["decision"]> {
  const job = preview.lastReady;
  if (!job) return null;
  try {
    const review = await read<CutReview>(
      url + "/previews/" + encodeURIComponent(job.id) + "/review",
      signal,
    );
    if (review.jobId !== job.id || review.revisionId !== revisionId)
      return "Unknown";
    if (review.blockedBy === "inputs" || review.blockedBy === "artifacts")
      return "Outdated";
    if (review.decision?.status === "Approved")
      return review.canExport && !review.blockedBy ? "Approved" : "Pending";
    return review.decision?.status ?? "Pending";
  } catch {
    return "Unknown";
  }
}

async function readProduction(
  url: string,
  revisionId: string,
  signal: AbortSignal,
): Promise<Production | null> {
  const takes = read<NarrationView>(url + "/narration", signal).then(
    (view) =>
      Array.isArray(view.takes)
        ? view.takes.filter((take) => take.state === "ready").length
        : null,
    () => null,
  );
  try {
    const preview = await read<PreviewView>(url + "/previews", signal);
    if (
      !Array.isArray(preview.visuals) ||
      preview.visuals.length !== 5 ||
      !Array.isArray(preview.selected) ||
      preview.selected.length !== 5
    )
      return null;
    const [ready, decision] = await Promise.all([
      takes,
      readDecision(url, preview, revisionId, signal),
    ]);
    return { preview, takes: ready, decision };
  } catch {
    return null;
  }
}

async function readVideo(
  topicId: string,
  base: string,
  signal: AbortSignal,
): Promise<VideoFacts> {
  const view = await read<RevisionView>(
    base + "/outputs/Video/revisions",
    signal,
  );
  if (view.topicId !== topicId || !Array.isArray(view.history)) throw Error();
  const revision = view.history[0]?.revision;
  const decoded = revision && decodeStoryboard(revision.text);
  if (!revision || decoded?.kind !== "storyboard")
    return {
      version: revision?.version ?? null,
      scenes: null,
      style: null,
      production: null,
    };
  const { scenes, style } = decoded.storyboard;
  return {
    version: revision.version,
    scenes: {
      count: scenes.length,
      seconds: scenes.reduce((sum, scene) => sum + scene.seconds, 0),
    },
    style,
    production: await readProduction(
      base + "/outputs/Video/revisions/" + encodeURIComponent(revision.id),
      revision.id,
      signal,
    ),
  };
}

type Own = Pick<Facts, "research" | "video"> & { failed: boolean };

/** The topic's own facts, read on opening, on refresh and when the window returns. */
function useFacts(topic: Topic, archived: boolean, refresh: number) {
  const [facts, setFacts] = useState<Own>({ failed: false });
  const { id, format } = topic;
  useEffect(() => {
    if (archived) return;
    const base = "/api/topics/" + encodeURIComponent(id);
    let controller = new AbortController();
    async function load() {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      const [research, video] = await Promise.all([
        readResearch(base, signal).catch(() => "failed" as const),
        format === "Post"
          ? undefined
          : readVideo(id, base, signal).catch(() => "failed" as const),
      ]);
      if (signal.aborted) return;
      const production = typeof video === "object" ? video.production : null;
      setFacts({
        research,
        video,
        failed:
          research === "failed" ||
          video === "failed" ||
          (typeof video === "object" &&
            video.scenes !== null &&
            (!production ||
              production.takes === null ||
              production.decision === "Unknown")),
      });
    }
    void load();
    window.addEventListener("focus", load);
    return () => {
      controller.abort();
      window.removeEventListener("focus", load);
    };
  }, [id, format, archived, refresh]);
  return facts;
}

/** Every stage of a topic in working order, what it holds and where it stands. */
export function TopicPipeline({
  topic,
  progress,
  loading,
  archived,
  disabled,
  refresh,
  run,
  onRetry,
  go,
}: {
  topic: Topic;
  progress?: TopicProgress;
  /** The shared progress has not settled yet. */
  loading: boolean;
  archived: boolean;
  disabled: boolean;
  /** Changes whenever the topic's saved work may have changed on this page. */
  refresh: number;
  /** The topic's draft run as last read. Undefined until the first read. */
  run: RunView | null | undefined | "failed";
  /** Read the shared progress and the topic's own facts again. */
  onRetry: () => void;
  go: Go;
}) {
  const { research, video, failed } = useFacts(topic, archived, refresh);
  const unread = !archived && (failed || (!loading && !progress));
  const rows = new Map(
    stages(topic.format, {
      progress,
      loading,
      research,
      video,
      run: run && run !== "failed" ? run.stages : run,
    }).map((row) => [row.key, row]),
  );
  return (
    <>
      <ol className="pipeline" aria-label="Topic stages">
        {sectionsFor(topic).map(([key, name, description]) => {
          const row = archived ? undefined : rows.get(key);
          const state = row?.state;
          const id = "stage-" + key;
          return (
            <li key={key}>
              <button
                type="button"
                aria-label={name}
                aria-describedby={id + (state ? " " + id + "-state" : "")}
                disabled={disabled}
                onClick={() => go(row?.open ?? key)}
              >
                <span className="step" aria-hidden="true" />
                <span className="stage">{name}</span>
                <span data-part="detail" id={id}>
                  {row?.detail ?? description}
                </span>
                {state && (
                  <span data-part="state" data-state={state} id={id + "-state"}>
                    {state}
                  </span>
                )}
                <span className="topic-chevron" aria-hidden="true">
                  ›
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {unread && (
        <p className="info" role="status">
          Some stages could not be read.{" "}
          <button type="button" className="secondary" onClick={onRetry}>
            Retry
          </button>
        </p>
      )}
    </>
  );
}
