import { useEffect, useRef, useState } from "react";
import type {
  Account,
  Topic,
  Delivery,
  VideoEdit,
  VideoPreview,
} from "@veyra/contracts";
import { networks, request, type Save } from "./shared";
import { when } from "./dates";

import dynamic from "next/dynamic";
const GuidedStudio = dynamic(
  () => import("../studio-run").then((m) => m.StudioRun),
  { loading: () => <p>Loading AI Studio…</p> },
);
const SceneTools = dynamic(
  () => import("../outputs").then((m) => m.OutputsPanel),
  {
    loading: () => <p>Loading saved video…</p>,
  },
);
const productionSteps = {
  studio: "AI Studio",
  video: "Storyboard",
  media: "Media & motion",
  narration: "Narration",
  preview: "Review cut",
};
type Step = keyof typeof productionSteps;
function ProductionRoom({
  topicId,
  title,
  invalidate,
}: {
  topicId: string;
  title: string;
  invalidate: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opening = useRef<AbortController | null>(null);
  useEffect(() => () => opening.current?.abort(), []);
  const [topic, set] = useState<Topic>();
  const [error, warn] = useState("");
  const [dirty, mark] = useState(false);
  const [step, select] = useState<Step>("studio");
  const [motionWarning, setMotionWarning] = useState("");
  useEffect(() => {
    if (!dirty && !motionWarning) return;
    function protect(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty, motionWarning]);
  function switchStep(next: Step) {
    if (
      next === step ||
      (motionWarning && !confirm(motionWarning)) ||
      (dirty && !confirm("Discard unsaved edits before changing steps?"))
    )
      return;
    setMotionWarning("");
    mark(false);
    select(next);
  }
  function close() {
    if (motionWarning && !confirm(motionWarning)) return;
    if (dirty && !confirm("Discard unsaved corrections?")) return;
    opening.current?.abort();
    dialog.current?.close();
    select("studio");
    set(undefined);
    setMotionWarning("");
    mark(false);
  }
  return (
    <>
      <button
        aria-label={"Generate & review · " + title}
        onClick={async () => {
          warn("");
          invalidate();
          opening.current?.abort();
          const controller = new AbortController();
          opening.current = controller;
          dialog.current?.showModal();
          try {
            const t = (
              await request<Topic[]>("topics", "", undefined, controller.signal)
            ).find((t) => t.id === topicId && t.format !== "Post");
            if (!t) throw Error("This topic is no longer active.");
            if (!controller.signal.aborted && dialog.current?.open) set(t);
          } catch (e) {
            if (!controller.signal.aborted) warn((e as Error).message);
          }
        }}
      >
        Generate & review
      </button>
      <dialog
        className="production-room"
        ref={dialog}
        aria-label="Video production studio"
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
      >
        <div className="line">
          <h2>{topic?.title ?? "Video production"}</h2>
          <button onClick={close}>Return to campaign</button>
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : topic ? (
          <>
            <nav className="line" aria-label="Video production steps">
              {(Object.keys(productionSteps) as Step[]).map((id) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={step === id}
                  onClick={() => switchStep(id)}
                >
                  {productionSteps[id]}
                </button>
              ))}
            </nav>
            {step === "studio" ? (
              <GuidedStudio
                topic={topic}
                onDirtyChange={mark}
                emptyAction="preview"
              />
            ) : (
              <SceneTools
                key={step}
                topicId={topic.id}
                topicTitle={topic.title}
                format={topic.format}
                style={topic.style}
                start={step}
                onMotionWarning={setMotionWarning}
                go={(target) =>
                  switchStep(
                    Object.hasOwn(productionSteps, target)
                      ? (target as Step)
                      : "studio",
                  )
                }
                // OutputsPanel already confirmed the discard before calling back.
                onBack={() => {
                  setMotionWarning("");
                  mark(false);
                  select("studio");
                }}
                onDirtyChange={mark}
              />
            )}
          </>
        ) : (
          <p>Opening topic…</p>
        )}
      </dialog>
    </>
  );
}
const initial: VideoEdit = {
  ratio: "original",
  fit: "contain",
  start: 0,
  end: 0,
  cover: 0,
};
function files(data: VideoPreview) {
  const bytes = Uint8Array.from(atob(data.base64), (c) => c.charCodeAt(0));
  return {
    mp4: URL.createObjectURL(new Blob([bytes], { type: "video/mp4" })),
    vtt: data.captions
      ? URL.createObjectURL(new Blob([data.captions], { type: "text/vtt" }))
      : undefined,
    cut: data.cut,
  };
}
export function ProductionActions({
  topicId,
  title,
  invalidate,
}: {
  topicId: string;
  title: string;
  invalidate: () => void;
}) {
  const base = "/?topic=" + encodeURIComponent(topicId) + "&section=";
  return (
    <div className="line">
      <ProductionRoom title={title} topicId={topicId} invalidate={invalidate} />
      {[
        ["studio", "Full workspace"],
        ["video", "Storyboard"],
        ["media", "Media & motion"],
        ["narration", "Narration"],
        ["preview", "Review cut"],
      ].map(([path, text]) => (
        <a
          key={path}
          aria-label={text + " · " + title}
          target="_blank"
          rel="noopener"
          href={base + path}
        >
          {text} ↗
        </a>
      ))}
    </div>
  );
}

export type RenditionDraft = { source: string; edit: VideoEdit; cost: string };
export function VideoProject({
  drafts,
  generation,
  p,
  account,
  secret,
  save,
  stale,
}: {
  drafts: import("./delivery-editor").DeliveryDrafts;
  generation: number;
  p: Delivery;
  account: Account;
  secret: string;
  save: Save;
  stale: boolean;
}) {
  const project = p.production!;
  const pinned = project.cut;
  const source = JSON.stringify(project);
  const editable = p.state === "draft" && !p.dispatch;
  const saved = drafts.get(p.id).rendition;
  const pending = editable && saved?.source === source ? saved : undefined;
  const [edit, change] = useState<VideoEdit>(
    pending?.edit ?? pinned ?? initial,
  );
  const [cost, setCost] = useState(
    pending?.cost ??
      (pinned?.costSen === undefined ? "" : String(pinned.costSen / 100)),
  );
  const [media, show] = useState<ReturnType<typeof files>>();
  const [error, warn] = useState("");
  const [busy, wait] = useState(false);
  const [watched, review] = useState(false);
  const [duration, length] = useState(0);
  const [cover, setCover] = useState("");
  const player = useRef<HTMLVideoElement>(null);
  const stop = useRef<AbortController | null>(null);

  function remember(next: VideoEdit, amount = cost) {
    drafts.update(p.id, { rendition: { source, edit: next, cost: amount } });
    change(next);
    setCost(amount);
  }
  useEffect(() => () => stop.current?.abort(), []);
  useEffect(
    () => () => {
      if (media) {
        URL.revokeObjectURL(media.mp4);
        if (media.vtt) URL.revokeObjectURL(media.vtt);
      }
    },
    [media],
  );
  function update(patch: Partial<VideoEdit>) {
    remember({ ...edit, ...patch });
    show(undefined);
    review(false);
    warn("");
    setCover("");
    length(0);
  }
  // Opening shared production invalidates every destination preview, preserving edits.
  useEffect(() => {
    if (!generation) return;
    stop.current?.abort();
    wait(false);
    show(undefined);
    review(false);
    warn("");
    setCover("");
    length(0);
  }, [generation]);
  async function load() {
    const controller = new AbortController();
    stop.current = controller;
    wait(true);
    warn("");
    show(undefined);
    review(false);
    length(0);
    setCover("");
    try {
      const result = await request<VideoPreview>(
        "social/video",
        secret,
        { id: p.id, edit },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (
        !editable &&
        (!pinned ||
          pinned.job !== result.cut.job ||
          pinned.revision !== result.cut.revision ||
          pinned.digest !== result.cut.digest)
      )
        throw Error(
          "The saved render changed. Return to draft and review again.",
        );
      show(files(result));
    } catch (e) {
      if (!controller.signal.aborted) warn((e as Error).message);
    } finally {
      if (!controller.signal.aborted) wait(false);
    }
  }
  function still() {
    const el = player.current;
    if (!el?.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = el.videoWidth;
    canvas.height = el.videoHeight;
    canvas.getContext("2d")?.drawImage(el, 0, 0);
    setCover(canvas.toDataURL("image/jpeg", 0.9));
  }
  return (
    <section className="video-project">
      <h3>
        {pinned ? "Reviewed video · " + pinned.ratio : "Account rendition"}
      </h3>
      <p>
        {stale
          ? "Approval changed. Check the topic and review again."
          : pinned
            ? "Cut " +
              pinned.job.slice(0, 8) +
              " · " +
              networks[account.network]
            : "Review this account’s crop and subtitles before scheduling."}
      </p>
      <details>
        <summary>
          {editable ? "Preview and approve rendition" : "Preview saved video"}
        </summary>
        <p>
          Review the current approved cut from the linked topic. Cropping may
          hide captions. Subtitle position affects the separate VTT file.
          Embedded text stays in the video.
        </p>
        {editable && (
          <fieldset disabled={busy}>
            {pending && (
              <button
                type="button"
                onClick={() => {
                  if (
                    !confirm(
                      "Discard pending rendition settings for " +
                        account.name +
                        "?",
                    )
                  )
                    return;
                  drafts.update(p.id, { rendition: undefined });
                  change(pinned ?? initial);
                  setCost(
                    pinned?.costSen === undefined
                      ? ""
                      : String(pinned.costSen / 100),
                  );
                  show(undefined);
                  review(false);
                  warn("");
                  setCover("");
                  length(0);
                }}
              >
                Discard rendition changes
              </button>
            )}
            <div className="line">
              <label>
                Aspect ratio
                <select
                  value={edit.ratio}
                  onChange={(e) =>
                    update({ ratio: e.target.value as VideoEdit["ratio"] })
                  }
                >
                  {["original", "9:16", "1:1", "16:9"].map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
              </label>
              <label>
                Framing
                <select
                  disabled={edit.ratio === "original"}
                  value={edit.fit}
                  onChange={(e) =>
                    update({ fit: e.target.value as VideoEdit["fit"] })
                  }
                >
                  <option value="contain">Fit with bars</option>
                  <option value="cover">Center crop</option>
                </select>
              </label>
              <label>
                Subtitle position · VTT
                <select
                  value={edit.placement ?? "auto"}
                  onChange={(e) =>
                    update({
                      placement: e.target.value as VideoEdit["placement"],
                    })
                  }
                >
                  <option value="auto">Original</option>
                  <option value="top">Top</option>
                  <option value="bottom">Bottom</option>
                </select>
              </label>
              <label>
                Start seconds
                <input
                  type="number"
                  min="0"
                  step=".1"
                  value={edit.start}
                  onChange={(e) =>
                    update({ start: Number(e.target.value), cover: 0 })
                  }
                />
              </label>
              <label>
                End · 0 for full
                <input
                  type="number"
                  min="0"
                  step=".1"
                  value={edit.end}
                  onChange={(e) =>
                    update({ end: Number(e.target.value), cover: 0 })
                  }
                />
              </label>
            </div>
          </fieldset>
        )}
        <button disabled={busy || (!editable && !pinned)} onClick={load}>
          {busy ? "Preparing video…" : "Load approved video"}
        </button>
        {error && <p role="alert">{error}</p>}
        {media && (
          <>
            <video
              ref={player}
              controls
              playsInline
              preload="metadata"
              src={media.mp4}
              aria-label={
                networks[account.network] + " video preview · " + account.name
              }
              onLoadedMetadata={(e) => {
                length(e.currentTarget.duration);
                if (edit.cover) e.currentTarget.currentTime = edit.cover;
              }}
              onLoadedData={() => {
                if (!edit.cover) still();
              }}
              onSeeked={() => {
                if (
                  Math.abs((player.current?.currentTime ?? 0) - edit.cover) <
                  0.05
                )
                  still();
              }}
              onEnded={() => review(true)}
              onError={() =>
                warn(
                  "This video cannot play. Check the trim range and browser codec.",
                )
              }
            >
              {media.vtt && (
                <track
                  kind="captions"
                  default={
                    edit.placement === "top" || edit.placement === "bottom"
                  }
                  src={media.vtt}
                  label="Topic captions"
                />
              )}
            </video>
            <p>
              {duration.toFixed(1)} seconds · {p.text}
            </p>
            {cover && <img alt="Selected video cover" src={cover} />}
            {editable && (
              <>
                <button
                  onClick={() => {
                    const el = player.current;
                    if (el) {
                      remember({ ...edit, cover: el.currentTime });
                      still();
                    }
                  }}
                >
                  Use current frame as cover
                </button>
                <label>
                  Allocated cost · MYR (optional)
                  <input
                    type="number"
                    min="0"
                    step=".01"
                    value={cost}
                    onChange={(e) => remember(edit, e.target.value)}
                  />
                </label>
                <p>
                  Play through to the end, then confirm this rendition for{" "}
                  {account.name}. Approval does not publish or schedule.
                </p>
                <button
                  className="primary"
                  disabled={
                    !watched ||
                    !duration ||
                    edit.cover >= duration ||
                    Number(cost) < 0
                  }
                  onClick={() => {
                    if (confirm("Approve this video for " + account.name + "?"))
                      save(
                        {
                          op: "approveVideo",
                          id: p.id,
                          confirmed: true,
                          cut: {
                            ...media.cut,
                            cover: edit.cover,
                            ...(cost
                              ? { costSen: Math.round(Number(cost) * 100) }
                              : {}),
                          },
                        },
                        () => drafts.update(p.id, { rendition: undefined }),
                      );
                  }}
                >
                  Approve rendition
                </button>
              </>
            )}
            {pinned &&
              pinned.digest === media.cut.digest &&
              pinned.revision === media.cut.revision &&
              (pinned.placement ?? "auto") ===
                (media.cut.placement ?? "auto") &&
              pinned.job === media.cut.job && (
                <div className="line">
                  <a download={pinned.digest + ".mp4"} href={media.mp4}>
                    Download MP4
                  </a>
                  {media.vtt && (
                    <a download="captions.vtt" href={media.vtt}>
                      Captions
                    </a>
                  )}
                  {cover && edit.cover === pinned.cover && (
                    <a download="cover.jpg" href={cover}>
                      Cover
                    </a>
                  )}
                </div>
              )}
          </>
        )}
      </details>
    </section>
  );
}

export function VideoResults({
  posts,
  accounts,
  hours,
}: {
  posts: Delivery[];
  accounts: Account[];
  hours: number;
}) {
  const videos = posts.filter(
    (p) => p.production?.cut || p.source?.kind === "Video",
  );
  if (!videos.length) return null;
  return (
    <details className="box">
      <summary>Video performance · {videos.length}</summary>
      {videos.map((p) => {
        const a = accounts.find((a) => a.id === p.account)!;
        const m = p.metrics.find((m) => m.hours === hours),
          cut = p.production?.cut;
        const completion = m?.details?.completionPercent;
        return (
          <article key={p.id}>
            <h3>
              {p.title} · {networks[a.network]} · {a.name}
            </h3>
            <p>
              {when(p.at)} ·{" "}
              {cut
                ? cut.ratio + " · " + cut.digest.slice(0, 12)
                : "Topic video"}{" "}
              · {p.campaign ?? "Unassigned"}
            </p>
            <p>
              {m
                ? m.views + " views · " + m.interactions + " interactions"
                : "Awaiting measurement"}{" "}
              ·{" "}
              {completion === undefined
                ? "Completion unavailable"
                : completion + "% completion"}{" "}
              ·{" "}
              {cut?.costSen === undefined
                ? "Cost unavailable"
                : "Allocated MYR " + (cut.costSen / 100).toFixed(2)}
            </p>
          </article>
        );
      })}
    </details>
  );
}
