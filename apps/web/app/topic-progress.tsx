import { useEffect, useState } from "react";
import type {
  OutputKind,
  TopicProgress,
  Topic,
  Result,
} from "@veyra/contracts";
import type { Destination, Go } from "./topic-workspace";

function valid(row: TopicProgress) {
  return (
    row &&
    typeof row.id === "string" &&
    typeof row.hasSource === "boolean" &&
    typeof row.verified === "boolean" &&
    (row.brief === null || Number.isSafeInteger(row.brief)) &&
    [row.Post, row.Video].every(
      (h) =>
        h === null ||
        (h &&
          Number.isSafeInteger(h.version) &&
          typeof h.needsReview === "boolean" &&
          (h.storyboard === undefined || typeof h.storyboard === "boolean") &&
          (h.previewReady === undefined || typeof h.previewReady === "boolean") &&
          ["Draft", "Approved", "Changes requested", "In review"].includes(
            h.status,
          )),
    )
  );
}

// One metadata read per library visit. Never authorize exports from these hints.
export function useProgress(rows: Topic[] | null, section: string) {
  const [progress, set] = useState<Map<string, TopicProgress>>();
  useEffect(() => {
    if (!rows?.length || !["library", "view", "outputs"].includes(section))
      return;
    const controller = new AbortController();
    const { signal } = controller;
    let latest = 0;
    async function read() {
      const attempt = ++latest;
      try {
        const res = await fetch("/api/topic-progress", {
          signal,
          cache: "no-store",
        });
        if (!res.ok) throw Error();
        const data: Result<TopicProgress[]> = await res.json();
        if (
          data.ret !== 0 ||
          !Array.isArray(data.data) ||
          !data.data.every(valid)
        )
          throw Error();
        if (!signal.aborted && latest === attempt)
          set(new Map(data.data.map((row) => [row.id, row])));
      } catch {
        if (!signal.aborted && latest === attempt) set(new Map());
      }
    }
    set(undefined);
    void read();
    if (section !== "outputs") window.addEventListener("focus", read);
    return () => {
      controller.abort();
      window.removeEventListener("focus", read);
    };
  }, [rows, section]);
  return progress;
}

export function prerequisite(row?: TopicProgress): [Destination, string] {
  if (!row || row.verified) return ["brief", "Prepare brief"];
  return ["research", row.hasSource ? "Verify a claim" : "Add a source"];
}
function nextStep(topic: Topic, row: TopicProgress): [Destination, string] {
  for (const kind of ["Post", "Video"] as const)
    if (row[kind]?.needsReview) return ["brief", "Review evidence"];
  for (const status of ["Changes requested", "In review", "Draft"]) {
    for (const kind of ["Post", "Video"] as const) {
      if (row[kind]?.status === status)
        return [
          kind === "Post" ? "post" : "video",
          (status === "In review"
            ? "Review "
            : status === "Draft"
              ? "Continue "
              : "Revise ") + (kind === "Post" ? "Post" : "script"),
        ];
    }
  }
  if (!row.brief) return prerequisite(row);
  if (topic.format !== "Video" && !row.Post) return ["post", "Write Post"];
  if (topic.format !== "Post")
    return row.Video?.storyboard
      ? ["preview", row.Video.previewReady ? "Review video" : "Prepare preview"]
      : ["video", "Start storyboard"];
  return ["post", "Post downloads"];
}
export function Progress({
  topic,
  row,
  loading,
  go,
}: {
  topic: Topic;
  row?: TopicProgress;
  loading: boolean;
  go: Go;
}) {
  if (!row)
    return (
      <p className="info">
        {loading ? "Checking progress…" : "Progress unavailable"}
      </p>
    );
  const [target, label] = nextStep(topic, row);
  function output(kind: OutputKind) {
    const head = row![kind];
    const status = head?.needsReview
      ? "Needs recheck"
      : (head?.status ?? "Not started");
    return (
      <button
        type="button"
        className="output-status"
        data-state={status}
        onClick={() => go(kind === "Post" ? "post" : "video")}
      >
        <span>
          {kind === "Video" ? "Video script" : kind}
          {head ? " r" + head.version : ""}
        </span>
        <strong>{status}</strong>
      </button>
    );
  }
  return (
    <div className="progress-card">
      <p>
        {row.brief
          ? "Brief " + row.brief + " frozen"
          : row.verified
            ? "Verified evidence"
            : row.hasSource
              ? "Research started"
              : "No sources yet"}
      </p>
      {topic.format !== "Video" && output("Post")}
      {topic.format !== "Post" && output("Video")}
      <button className="primary" type="button" onClick={() => go(target)}>
        {label} →
      </button>
    </div>
  );
}
