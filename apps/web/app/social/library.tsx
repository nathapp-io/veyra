import { useEffect, useState } from "react";
import type { MediaAsset, SocialAsset, Topic } from "@veyra/contracts";
import { request } from "./shared";

export function useAsset(file: SocialAsset | undefined, secret: string) {
  const [src, set] = useState("");
  const [error, warn] = useState(false);
  useEffect(() => {
    if (!file) return;
    const stop = new AbortController();
    let url = "";
    set("");
    warn(false);
    request<{ mime: string; base64: string }>(
      "social/media",
      secret,
      file,
      stop.signal,
    )
      .then((r) => {
        if (stop.signal.aborted) return;
        const raw = atob(r.base64);
        url = URL.createObjectURL(
          new Blob([Uint8Array.from(raw, (c) => c.charCodeAt(0))], {
            type: r.mime,
          }),
        );
        set(url);
        format(r.mime);
      })
      .catch(() => {
        if (!stop.signal.aborted) warn(true);
      });
    return () => {
      stop.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [file?.topic, file?.asset, secret]);
  const [mime, format] = useState("");
  return { src, error, mime, movie: mime === "video/mp4" };
}
export function AssetPreview({
  file,
  secret,
}: {
  file: SocialAsset;
  secret: string;
}) {
  return <AssetContent {...useAsset(file, secret)} />;
}
export function AssetContent({
  src,
  error,
  movie,
  mime,
}: ReturnType<typeof useAsset>) {
  if (error)
    return (
      <p role="alert">
        Media unavailable. Check the source topic and its backup.
      </p>
    );
  if (!src) return <p>Opening media…</p>;
  return (
    <div className="asset-preview">
      {movie ? (
        <video aria-label="Attached clip" src={src} controls playsInline />
      ) : (
        <img alt="Attached post preview" src={src} />
      )}
      <a download={"social-media." + mime.split("/")[1]} href={src}>
        Download for manual posting
      </a>
    </div>
  );
}
export function Attachment({
  file,
  secret,
}: {
  file: SocialAsset;
  secret: string;
}) {
  const [open, toggle] = useState(false);
  return (
    <details onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>Attached media · Manual posting only</summary>
      {open && <AssetPreview file={file} secret={secret} />}
    </details>
  );
}
export function Library({
  secret,
  onPick,
}: {
  secret: string;
  onPick: (s: SocialAsset) => void;
}) {
  const [topics, list] = useState<Topic[]>([]);
  const [topic, choose] = useState("");
  const [files, assets] = useState<MediaAsset[]>([]);
  const [asset, select] = useState("");
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  useEffect(() => {
    request<Topic[]>("topics", "")
      .then(list)
      .catch(() => warn("Topics unavailable."));
  }, []);
  useEffect(() => {
    if (!topic) return;
    const stop = new AbortController();
    wait(true);
    request<MediaAsset[]>("social/media", secret, { topic }, stop.signal)
      .then((data) => {
        if (!stop.signal.aborted) assets(data);
      })
      .catch(() => {
        if (!stop.signal.aborted) warn("Cannot load this library.");
      })
      .finally(() => {
        if (!stop.signal.aborted) wait(false);
      });
    return () => stop.abort();
  }, [topic, secret]);
  const picked = files.find((f) => f.id === asset);
  async function upload(form: HTMLFormElement) {
    const body = new FormData(form),
      file = body.get("file");
    if (!(file instanceof File) || !file.size || file.size > 10 * 1024 * 1024) {
      warn("Choose a file up to 10 MiB.");
      return;
    }
    wait(true);
    warn("");
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const saved = await request<MediaAsset>(
        "topics/" + encodeURIComponent(topic) + "/media",
        "",
        {
          name: file.name,
          mime: file.type,
          base64,
          rights: body.get("rights"),
          approved: true,
        },
      );
      if (!saved) throw Error();
      assets([...files, saved]);
      select(saved.id);
      form.reset();
    } catch {
      warn("Import failed. Check file format, name and rights.");
    } finally {
      wait(false);
    }
  }
  return (
    <section className="grid">
      <div className="box">
        <h2>Media library</h2>
        <p>
          Choose an active topic to browse its original images and videos.
          Attach one to a post for manual delivery.
        </p>
        <label>
          Media topic
          <select
            value={topic}
            disabled={busy}
            onChange={(e) => {
              choose(e.target.value);
              assets([]);
              select("");
              warn("");
            }}
          >
            <option value="">Select a topic</option>
            {topics.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
        </label>
        {!topics.length && (
          <a href="/" target="_blank" rel="noopener">
            Create a topic in Veyra ↗
          </a>
        )}
        {topic && (
          <form
            key={topic}
            onSubmit={(e) => {
              e.preventDefault();
              void upload(e.currentTarget);
            }}
          >
            <label>
              Image or video · PNG, JPEG or MP4
              <input
                type="file"
                name="file"
                accept="image/png,image/jpeg,video/mp4"
                required
              />
            </label>
            <label>
              Rights or license
              <input name="rights" required maxLength={500} />
            </label>
            <label>
              <input type="checkbox" required /> I have permission to use this
              media
            </label>
            <button disabled={busy}>Import into topic</button>
          </form>
        )}
        {busy && <p role="status">Loading media…</p>}
        {error && <p role="alert">{error}</p>}
        {files.map((f) => (
          <button
            key={f.id}
            aria-pressed={f.id === asset}
            onClick={() => select(f.id)}
          >
            {f.name} · {Math.ceil(f.size / 1024)} KB
          </button>
        ))}
      </div>
      <div className="box">
        <h2>{picked?.name ?? "Preview"}</h2>
        {picked ? (
          <>
            <AssetPreview secret={secret} file={{ topic, asset }} />
            <p>{picked.rights}</p>
            <button
              className="primary"
              onClick={() => onPick({ topic, asset })}
            >
              Create post with media
            </button>
          </>
        ) : (
          <p>Select an asset to review it here.</p>
        )}
      </div>
    </section>
  );
}
