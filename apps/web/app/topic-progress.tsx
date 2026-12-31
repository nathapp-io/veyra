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
          (h.previewReady === undefined ||
            typeof h.previewReady === "boolean") &&
          ["Draft", "Approved", "Changes requested", "In review"].includes(
            h.status,
          )),
    )
  );
}

// One metadata read per library or topic-section visit. Never authorize
// exports from these hints.
const progressSections = [
  "library",
  "view",
  "outputs",
  "research",
  "brief",
  "generate",
];
export function useProgress(rows: Topic[] | null, section: string) {
  // A settled read only answers for the rows and section it was made for, so
  // a changed section reports loading until its own read settles.
  const [progress, setProgress] = useState<{
    rows: Topic[];
    section: string;
    map: Map<string, TopicProgress>;
  }>();
  useEffect(() => {
    if (!rows?.length || !progressSections.includes(section)) return;
    const source = rows;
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
        if (data.ret !== 0 || !Array.isArray(data.data)) throw Error();
        if (!signal.aborted && latest === attempt)
          setProgress({
            rows: source,
            section,
            map: new Map(data.data.filter(valid).map((row) => [row.id, row])),
          });
      } catch {
        if (!signal.aborted && latest === attempt)
          setProgress({ rows: source, section, map: new Map() });
      }
    }
    void read();
    if (section !== "outputs") window.addEventListener("focus", read);
    return () => {
      controller.abort();
      window.removeEventListener("focus", read);
    };
  }, [rows, section]);
  return progress && progress.rows === rows && progress.section === section
    ? progress.map
    : undefined;
}

export function prerequisite(row?: TopicProgress): [Destination, string] {
  if (!row || row.verified) return ["brief", "Prepare brief"];
  return ["research", row.hasSource ? "Verify a claim" : "Add a source"];
}
/**
 * The one next action for a topic. A missing or invalid progress row is
 * treated as a topic with no output, because opening the guided studio
 * preview is read only. A topic without an output always offers Generate
 * draft, whatever its sources, claims or brief say.
 */
export function nextStep(
  topic: Topic,
  row?: TopicProgress,
): [Destination, string] {
  if (row) {
    for (const kind of ["Post", "Video"] as const)
      if (row[kind]?.needsReview) return ["brief", "Recheck evidence"];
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
    if (row.Post || row.Video) {
      if (!row.brief) return prerequisite(row);
      if (topic.format !== "Video" && !row.Post) return ["post", "Write Post"];
      if (topic.format !== "Post")
        return row.Video?.storyboard
          ? [
              "preview",
              row.Video.previewReady ? "Review video" : "Prepare preview",
            ]
          : ["video", "Start storyboard"];
      return ["post", "Post downloads"];
    }
  }
  return ["studio", "Generate draft"];
}
export function Progress({
  topic,
  row,
  loading,
  go,
  action = true,
}: {
  topic: Topic;
  row?: TopicProgress;
  loading: boolean;
  go: Go;
  /** The topic page header carries the action, so the block omits its button. */
  action?: boolean;
}) {
  const [target, label] = nextStep(topic, row);
  if (!row)
    return (
      <div className="progress-card">
        <p className="info">
          {loading ? "Checking progress…" : "Progress unavailable"}
        </p>
        {!loading && action && (
          <button
            className="primary"
            type="button"
            onClick={() => go(target)}
          >
            {label} →
          </button>
        )}
      </div>
    );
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
          ? "Brief " + row.brief + " confirmed"
          : row.verified
            ? "Verified evidence"
            : row.hasSource
              ? "Research started"
              : "No sources yet"}
      </p>
      {topic.format !== "Video" && output("Post")}
      {topic.format !== "Post" && output("Video")}
      {action && (
        <button className="primary" type="button" onClick={() => go(target)}>
          {label} →
        </button>
      )}
    </div>
  );
}
