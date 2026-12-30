// Diagnostic flags for a 49-frame Wan candidate. These do not establish
// object identity, factual accuracy, aesthetic quality or editorial approval.
export function measureFrames(frames: Uint8ClampedArray[]) {
  if (
    frames.length !== 49 ||
    frames[0].length === 0 ||
    frames.some((f) => f.length !== frames[0].length)
  )
    throw Error();
  let run = 0,
    longest = 0,
    dark = 0,
    bright = 0,
    jumps = 0;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i],
      prev = frames[i - 1];
    let delta = 0,
      sum = 0;
    for (let j = 0; j < f.length; j++) {
      sum += f[j];
      if (prev) delta += Math.abs(f[j] - prev[j]);
    }
    if (sum / f.length < 8) dark++;
    if (sum / f.length > 247) bright++;
    if (prev) {
      const change = delta / f.length;
      run = change < 0.6 ? run + 1 : 0;
      longest = Math.max(longest, run);
      if (change > 45) jumps++;
    }
  }
  return { longest, dark, bright, jumps };
}

export async function scanClip(url: string, signal: AbortSignal) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const canvas = document.createElement("canvas");
  canvas.width = 48;
  canvas.height = 80;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw Error();
  function wait(event: string) {
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", fail);
        video.removeEventListener("error", fail);
        video.removeEventListener(event, ok);
      };
      const fail = () => {
        cleanup();
        reject(Error());
      };
      const ok = () => {
        cleanup();
        resolve();
      };
      const timer = setTimeout(fail, 4000);
      video.addEventListener(event, ok);
      video.addEventListener("error", fail);
      signal.addEventListener("abort", fail);
      if (signal.aborted) fail();
    });
  }
  try {
    const loaded = wait("loadeddata");
    video.src = url;
    await loaded;
    if (
      video.videoWidth !== 480 ||
      video.videoHeight !== 832 ||
      !Number.isFinite(video.duration) ||
      Math.abs(video.duration - 49 / 24) > 0.05
    )
      throw Error();
    const frames = [];
    for (let i = 0; i < 49; i++) {
      const sought = wait("seeked");
      video.currentTime = (i + 0.5) / 24;
      await sought;
      context.drawImage(video, 0, 0, 48, 80);
      const pixels = context.getImageData(0, 0, 48, 80).data;
      const frame = new Uint8ClampedArray(48 * 80);
      for (let j = 0; j < frame.length; j++)
        frame[j] =
          (pixels[4 * j] + 2 * pixels[4 * j + 1] + pixels[4 * j + 2]) / 4;
      frames.push(frame);
    }
    return measureFrames(frames);
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}

export const categories = [
  "Identity",
  "Plausibility",
  "Stability",
  "Motion",
  "Usefulness",
];
export function rating(scores: number[], reject: boolean) {
  if (reject) return "Rejected";
  if (
    scores.length !== categories.length ||
    scores.some((s) => !Number.isInteger(s) || s < 1 || s > 5)
  )
    return "Unrated";
  return (
    (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) +
    "/5 · " +
    (scores.every((s) => s >= 4) ? "Strong" : "Review")
  );
}
