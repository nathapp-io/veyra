import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VideoEdit, VideoCut, VideoPreview } from "@veyra/contracts";
import type { TopicStore } from "../topics/topic-store";
import { InvalidPlan } from "./ideas";

const exec = promisify(execFile);
function check(v: unknown, msg = "Check the video settings."): asserts v {
  if (!v) throw new InvalidPlan(msg);
}
export function editSettings(v: VideoEdit): VideoEdit {
  check(
    v &&
      ["original", "9:16", "1:1", "16:9"].includes(v.ratio) &&
      ["contain", "cover"].includes(v.fit) &&
      (v.placement === undefined ||
        ["auto", "top", "bottom"].includes(v.placement)),
  );
  check(
    [v.start, v.end, v.cover].every(
      (x) => Number.isFinite(x) && x >= 0 && x < 86400,
    ) &&
      (!v.end || v.end > v.start),
    "Choose a valid trim range.",
  );
  return {
    ...(v.placement ? { placement: v.placement } : {}),
    ratio: v.ratio,
    fit: v.fit,
    start: v.start,
    end: v.end,
    cover: v.cover,
  };
}
export function validateCut(c: VideoCut): VideoCut {
  const edit = editSettings(c);
  check(
    [c.job, c.revision].every(
      (s) => typeof s === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(s),
    ) &&
      typeof c.digest === "string" &&
      /^[0-9a-f]{64}$/.test(c.digest),
  );
  check(
    c.costSen === undefined ||
      (Number.isSafeInteger(c.costSen) && c.costSen >= 0),
  );
  return {
    ...edit,
    job: c.job,
    revision: c.revision,
    digest: c.digest,
    ...(c.costSen === undefined ? {} : { costSen: c.costSen }),
  };
}
export async function approved(
  store: TopicStore,
  topic: string,
  active?: ReadonlySet<string>,
) {
  const v = await store.readRevisions(topic, "Video");
  const head = v && "history" in v ? v.history[0] : undefined;
  if (
    !head ||
    head.needsReview ||
    head.editorial?.status !== "Approved" ||
    !(active?.has(topic) ?? (await store.list()).some((t) => t.id === topic))
  )
    return;
  const revision = head.revision.id;
  const job = (await store.readPreview(topic, revision))?.lastReady?.id;
  if (!job) return;
  const review = await store.readCutReview(topic, revision, job);
  if (review && "canExport" in review && review.canExport)
    return { revision, job };
}
let busy = false;
const dimensions = {
  "9:16": "720:1280",
  "1:1": "1080:1080",
  "16:9": "1280:720",
};
export async function render(bytes: Buffer, edit: VideoEdit) {
  const e = editSettings(edit);
  if (e.ratio === "original" && !e.start && !e.end) return bytes;
  check(!busy, "Another video is rendering. Try again shortly.");
  busy = true;
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "veyra-cut-"));
    const input = join(dir, "source.mp4"),
      output = join(dir, "render.mp4");
    await writeFile(input, bytes, { mode: 0o600 });
    const args = [
      "-nostdin",
      "-loglevel",
      "error",
      "-protocol_whitelist",
      "file",
      "-f",
      "mov",
      "-i",
      input,
      "-ss",
      String(e.start),
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-map_metadata",
      "-1",
      "-threads",
      "2",
    ];
    if (e.end) args.push("-t", String(e.end - e.start));
    if (e.ratio !== "original") {
      const d = dimensions[e.ratio];
      args.push(
        "-vf",
        (e.fit === "cover"
          ? "scale=" + d + ":force_original_aspect_ratio=increase,crop=" + d
          : "scale=" +
            d +
            ":force_original_aspect_ratio=decrease,pad=" +
            d +
            ":(ow-iw)/2:(oh-ih)/2") + ",setsar=1",
      );
    }
    await exec(
      "ffmpeg",
      [
        ...args,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        output,
      ],
      { timeout: 120000, maxBuffer: 65536 },
    );
    const result = await readFile(output);
    check(result.length > 512);
    return result;
  } catch {
    throw new InvalidPlan(
      "Could not render this cut. Check FFmpeg, source and trim times.",
    );
  } finally {
    busy = false;
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

export function trimVtt(vtt: string, edit: VideoEdit) {
  if (edit.placement === "top" || edit.placement === "bottom") {
    const line = edit.placement === "top" ? "10%" : "80%";
    vtt = vtt.replace(
      /^([\d:.]+ --> [\d:.]+)([^\r\n]*)/gm,
      (_, timing: string, settings: string) =>
        timing + settings.replace(/\s+line:\S+/g, "") + " line:" + line,
    );
  }
  if (!edit.start && !edit.end) return vtt;
  const ms = (s: string) =>
    Math.round(s.split(":").reduce((t, v) => t * 60 + Number(v), 0) * 1000);
  const stamp = (n: number) => new Date(n).toISOString().slice(11, 23);
  const lo = Math.round(edit.start * 1000),
    hi = edit.end ? Math.round(edit.end * 1000) : Infinity;
  const cues = ["WEBVTT"];
  for (const block of vtt.replaceAll("\r", "").split(/\n{2,}/)) {
    const m = block.match(/([\d:.]+) --> ([\d:.]+)/);
    if (!m) continue;
    const a = Math.max(lo, ms(m[1])),
      b = Math.min(hi, ms(m[2]));
    if (a < b)
      cues.push(block.replace(m[0], stamp(a - lo) + " --> " + stamp(b - lo)));
  }
  return cues.join("\n\n") + "\n";
}

// Cache only deterministic transform results. Recheck topic, approval and bytes on every send gate.
const digests = new Map<string, string>();
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
function key(bytes: Buffer, e: VideoEdit) {
  return JSON.stringify([hash(bytes), e.ratio, e.fit, e.start, e.end]);
}
function remember(bytes: Buffer, e: VideoEdit, output: Buffer) {
  const digest = hash(output);
  if (digests.size >= 100) digests.delete(digests.keys().next().value!);
  digests.set(key(bytes, e), digest);
  return digest;
}
export async function matchesVideo(
  store: TopicStore,
  topic: string,
  expected: VideoCut,
) {
  const current = await approved(store, topic);
  if (
    !current ||
    current.job !== expected.job ||
    current.revision !== expected.revision
  )
    return false;
  const bytes = await store.exportCut(
    topic,
    current.revision,
    current.job,
    "video",
  );
  if (!Buffer.isBuffer(bytes)) return false;
  const digest =
    digests.get(key(bytes, expected)) ??
    remember(bytes, expected, await render(bytes, expected));
  return digest === expected.digest;
}
export async function produce(
  store: TopicStore,
  topic: string,
  settings: VideoEdit,
): Promise<VideoPreview> {
  const edit = editSettings(settings);
  const current = await approved(store, topic);
  check(
    current,
    "Approve the current script and final cut in the topic first.",
  );
  const { revision, job } = current;
  const bytes = await store.exportCut(topic, revision, job, "video");
  check(Buffer.isBuffer(bytes), "The reviewed cut is unavailable.");
  const output = await render(bytes, edit);
  const captions = await store.exportCut(topic, revision, job, "captions");
  const latest = await approved(store, topic);
  check(
    latest?.job === job && latest.revision === revision,
    "The cut changed. Review it again.",
  );
  return {
    cut: {
      ...edit,
      revision,
      job,
      digest: remember(bytes, edit, output),
    },
    base64: output.toString("base64"),
    ...(Buffer.isBuffer(captions)
      ? { captions: trimVtt(captions.toString(), edit) }
      : {}),
  };
}
