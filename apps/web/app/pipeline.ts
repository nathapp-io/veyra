import type {
  Format,
  OutputProgress,
  PreviewView,
  StudioRunStatus,
  StudioStage,
  StudioStageKey,
  Style,
  TopicProgress,
} from "@veyra/contracts";

export type StageKey =
  "research" | "brief" | "post" | "video" | "media" | "narration" | "preview";
/** A null state means nothing is known, so the row claims nothing. */
export type Stage = {
  key: StageKey;
  detail: string;
  state: string | null;
  /** The row's work waits in the draft run, so it opens there. */
  open?: "studio";
};

export type Production = {
  preview: PreviewView;
  /** Finished takes to choose from, or null when they could not be read. */
  takes: number | null;
  /**
   * The last finished cut's decision. Outdated when its inputs changed since,
   * Unknown when it could not be read, null without a cut.
   */
  decision:
    | "Approved"
    | "Changes requested"
    | "Pending"
    | "Outdated"
    | "Unknown"
    | null;
};
export type VideoFacts = {
  version: number | null;
  /** Null while there is no script or it is plain text. */
  scenes: { count: number; seconds: number } | null;
  style: Style | null;
  production: Production | null;
};
type DraftRun = {
  status: StudioRunStatus;
  stages: Pick<StudioStage, "stage" | "state">[];
};
export type Facts = {
  /** The shared progress has not settled yet. */
  loading?: boolean;
  /** Shared, coarse and quick. Stands in until the topic's own reads arrive. */
  progress?: TopicProgress;
  research?: { sources: number; verified: number } | "failed";
  video?: VideoFacts | "failed";
  /**
   * The current draft run, its stages in the order it works through them. Null
   * without a run, undefined until it was read.
   */
  run?: DraftRun | null | "failed";
};

type Row = [detail: string, state: string | null];
const UNKNOWN: Row = ["Could not check", null];
const CHECKING: Row = ["Checking…", null];
const missing = ({ loading }: Facts) => (loading ? CHECKING : UNKNOWN);
const count = (n: number, one: string) => n + " " + one + (n === 1 ? "" : "s");

function research(facts: Facts): Row {
  const { research: own, progress } = facts;
  if (own === "failed") return UNKNOWN;
  if (own) {
    if (!own.sources) return ["No sources yet", "Not started"];
    return [
      count(own.sources, "source") +
        ", " +
        (own.verified
          ? count(own.verified, "verified claim")
          : "no verified claims"),
      own.verified ? "Ready" : "In progress",
    ];
  }
  if (!progress) return missing(facts);
  if (progress.verified) return ["Verified evidence", "Ready"];
  return progress.hasSource
    ? ["Research started", "In progress"]
    : ["No sources yet", "Not started"];
}

function brief(facts: Facts): Row {
  const { progress } = facts;
  if (!progress) return missing(facts);
  if (progress.brief !== null)
    return ["Brief " + progress.brief + " confirmed", "Ready"];
  return progress.Post?.needsReview || progress.Video?.needsReview
    ? ["Evidence changed", "Needs recheck"]
    : ["Not confirmed yet", "Not started"];
}

function editorial(head: OutputProgress) {
  if (head.needsReview) return "Needs recheck";
  return head.status === "In review" ? "Needs review" : head.status;
}

function post(facts: Facts): Row {
  const { progress } = facts;
  if (!progress) return missing(facts);
  return progress.Post
    ? ["Revision " + progress.Post.version, editorial(progress.Post)]
    : ["No post yet", "Not started"];
}

function storyboard(facts: Facts): Row {
  const { progress, video } = facts;
  if (!progress) return missing(facts);
  if (!progress.Video) return ["No storyboard yet", "Not started"];
  const revision = "Revision " + progress.Video.version;
  // The two reads can straddle a save, so only describe a matching revision.
  const own =
    video && video !== "failed" && video.version === progress.Video.version
      ? video
      : null;
  return [
    revision +
      (!own
        ? ""
        : own.scenes
          ? ", " +
            count(own.scenes.count, "scene") +
            ", " +
            count(own.scenes.seconds, "second")
          : ", plain text"),
    editorial(progress.Video),
  ];
}

function visuals({ style, production }: VideoFacts) {
  const { visuals: ids, visualMimes } = production!.preview;
  return ids.filter(
    (id, i) =>
      id && (style !== "Documentary" || visualMimes?.[i] === "video/mp4"),
  ).length;
}

function media(video: VideoFacts): Row {
  const n = visuals(video);
  return [
    n +
      " of 5 scenes have " +
      (video.style === "Documentary" ? "a clip" : "media"),
    n === 5
      ? "Ready"
      : n
        ? "In progress"
        : video.style === "Simple"
          ? "Optional"
          : "Not started",
  ];
}

const voices = ({ production }: VideoFacts) =>
  production!.preview.selected.filter(Boolean).length;

function narration(video: VideoFacts): Row {
  const { preview, takes } = video.production!;
  const chosen = voices(video);
  if (preview.audioId) return ["Audio file chosen", "Ready"];
  if (chosen)
    return [
      chosen + " of 5 scenes have a voice",
      chosen === 5 ? "Ready" : "In progress",
    ];
  if (takes === null) return UNKNOWN;
  return takes
    ? [count(takes, "take") + " to listen to", "In progress"]
    : ["No voice yet", "Not started"];
}

function preview(video: VideoFacts, stale: boolean): Row {
  const { preview: view, decision } = video.production!;
  const latest = view.latest?.state;
  if (latest === "queued" || latest === "running")
    return ["Rendering", "In progress"];
  if (view.lastReady && stale) return ["Evidence changed", "Needs recheck"];
  if (latest === "failed" || latest === "interrupted")
    return ["Last render did not finish", "Needs attention"];
  if (view.lastReady) {
    if (decision === "Unknown") return UNKNOWN;
    if (decision === "Outdated")
      return ["Cut is out of date", "Needs attention"];
    if (decision === "Approved") return ["Cut approved", "Approved"];
    if (decision === "Changes requested")
      return ["Changes requested on the cut", "Changes requested"];
    return ["Cut ready to watch", "Needs review"];
  }
  const looks = video.style === "Simple" || visuals(video) === 5;
  const chosen = voices(video);
  const sounds = !!view.audioId || chosen === 5;
  // Silence is a choice in Preview, so a missing voice does not block a render.
  const detail = !looks
    ? sounds
      ? "Waiting for media"
      : "Waiting for media and narration"
    : sounds
      ? "Ready to render"
      : chosen
        ? "Waiting for narration"
        : "Ready to render, no voice yet";
  return [detail, "Not started"];
}

/** The run stages behind each row. Aligning captions is part of the preview. */
const runStages: Partial<Record<StageKey, StudioStageKey[]>> = {
  post: ["post"],
  video: ["storyboard"],
  media: ["visuals"],
  narration: ["narration"],
  preview: ["alignment", "render"],
};

/**
 * What the draft run says about an output with nothing saved. Research and
 * Brief have no entry: saving a run needs the creator's own confirmed brief.
 */
function drafted(
  key: StageKey,
  first: StageKey,
  run: Facts["run"],
): Row | null {
  const mine = runStages[key];
  if (!mine || run === null) return null;
  // Nothing is saved, but a draft may exist, so do not call it not started.
  if (run === undefined) return CHECKING;
  if (run === "failed") return UNKNOWN;
  // Trouble or work before the first draft has no output row of its own.
  const owns = (stage: StudioStageKey) =>
    mine.includes(stage) ||
    (key === first && (stage === "evidence" || stage === "brief"));
  const settled = ({ state }: DraftRun["stages"][number]) =>
    state === "done" || state === "skipped";
  // The status decides what the first unfinished stage means. A run the creator
  // stopped keeps saying its last step is running.
  const live = run.status === "queued" || run.status === "running";
  const next = run.stages.find((s) => !settled(s));
  if (next && owns(next.stage))
    return live
      ? ["The draft run is on this now", "In progress"]
      : ["The draft run stopped here", "Needs attention"];
  const own = run.stages.filter((s) => mine.includes(s.stage));
  if (!own.length || !own.every(settled)) return null;
  // Finished but held back: its inputs changed, so it cannot be saved as it is.
  return !next && run.status === "blocked"
    ? ["Drafted, but the run needs a check first", "Needs attention"]
    : ["In the draft run, not saved yet", "Draft ready"];
}

/** What each stage of a topic holds and where it stands. Hints, not permission. */
export function stages(format: Format, facts: Facts): Stage[] {
  const { video } = facts;
  const made = (describe: (video: VideoFacts) => Row): Row => {
    if (!video) return CHECKING;
    if (video === "failed") return UNKNOWN;
    if (!video.scenes) return ["Needs a saved storyboard", "Not started"];
    return video.production ? describe(video) : UNKNOWN;
  };
  const rows: [StageKey, Row][] = [
    ["research", research(facts)],
    ["brief", brief(facts)],
  ];
  if (format !== "Video") rows.push(["post", post(facts)]);
  if (format !== "Post")
    rows.push(
      ["video", storyboard(facts)],
      ["media", made(media)],
      ["narration", made(narration)],
      [
        "preview",
        made((v) => preview(v, !!facts.progress?.Video?.needsReview)),
      ],
    );
  const first = format === "Video" ? "video" : "post";
  return rows.map(([key, [detail, state]]) => {
    // Saved work wins. Media and voices belong to the run only until a script
    // is saved, because from then on the saved storyboard has its own.
    const unsaved =
      state === "Not started" &&
      (key === "post" || facts.progress?.Video === null);
    const draft = unsaved ? drafted(key, first, facts.run) : null;
    if (!draft) return { key, detail, state };
    return {
      key,
      detail: draft[0],
      state: draft[1],
      ...(draft[1] === null ? {} : { open: "studio" as const }),
    };
  });
}
