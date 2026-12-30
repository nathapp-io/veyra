import { useEffect, useState } from "react";
import type {
  Delivery,
  SocialAsset,
  Account,
  SocialView,
  Topic,
  RevisionView,
  OutputKind,
  Source,
} from "@veyra/contracts";
import {
  label,
  local,
  iso,
  networks,
  request,
  value,
  type Save,
  type Ask,
} from "./shared";

import { AssetContent, useAsset } from "./library";
import { Platform } from "./demo/visuals";
export function Composer({
  b,
  initial,
  videoMode = false,
  videoCampaign = "",
  topic,
  copy,
  media,
  secret,
  save,
  ask,
}: {
  b: SocialView;
  initial: string;
  videoMode?: boolean;
  videoCampaign?: string;
  topic: string;
  copy?: Delivery;
  media?: SocialAsset;
  secret: string;
  save: Save;
  ask: Ask;
}) {
  const [videoTopic, chooseVideo] = useState(copy?.production?.topic ?? ""),
    [style, chooseStyle] = useState<"Color" | "Simple" | "Documentary">(
      "Color",
    );
  const [attachment, attach] = useState(media);
  const preview = useAsset(attachment, secret);
  const [campaign, setCampaign] = useState(copy?.campaign ?? videoCampaign);
  const [brand, select] = useState(initial || b.brands[0]),
    [chosen, check] = useState<string[]>([]),
    [title, name] = useState(copy?.title ?? ""),
    [text, write] = useState(copy?.text ?? "");
  const [topics, list] = useState<Topic[]>([]),
    [id, pick] = useState(topic),
    [kind, format] = useState<OutputKind>("Post"),
    [source, link] = useState<Source | undefined>(
      videoMode ? undefined : copy?.source,
    ),
    [info, note] = useState("");
  const [combined, both] = useState(false);
  const [at, time] = useState(() =>
    local(new Date(Date.now() + 3600000).toISOString()),
  );
  useEffect(() => {
    request<Topic[]>("topics", "")
      .then(list)
      .catch(() => note("Topics unavailable."));
  }, []);
  useEffect(() => {
    if (!id || !topics.length) return;
    const t = topics.find((t) => t.id === id);
    if (!t) {
      note("Topic unavailable.");
      return;
    }
    let active = true;
    name(t.title);
    write("");
    link(undefined);
    check([]);
    note("Checking approval…");
    request<RevisionView>(
      "topics/" + encodeURIComponent(id) + "/outputs/" + kind + "/revisions",
      "",
    )
      .then(async (v) => {
        if (!active) return;
        const h = v.history[0];
        if (!h || h.needsReview || h.editorial?.status !== "Approved") {
          note("Approve this revision in Topics first.");
          return;
        }
        if (combined && kind === "Video") {
          const post = await request<RevisionView>(
            "topics/" + encodeURIComponent(id) + "/outputs/Post/revisions",
            "",
          );
          if (!active) return;
          const c = post.history[0];
          if (!c || c.needsReview || c.editorial?.status !== "Approved") {
            note("Approve the companion Post first.");
            return;
          }
          link({
            topic: id,
            kind,
            revision: h.revision.id,
            captionRevision: c.revision.id,
          });
          write(c.revision.text);
          note(
            "Video r" + h.revision.version + " and Post r" + c.revision.version,
          );
          return;
        }
        link({ topic: id, kind, revision: h.revision.id });
        write(kind === "Post" ? h.revision.text : "");
        note(
          "Approved " +
            kind +
            " r" +
            h.revision.version +
            (kind === "Video" ? " · Export the approved cut in Topics." : ""),
        );
      })
      .catch(() => {
        if (active) note("No eligible revision for this format.");
      });
    return () => {
      active = false;
    };
  }, [id, kind, topics, combined]);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        save({
          op: "plan",
          video: videoMode
            ? videoTopic
              ? { topic: videoTopic }
              : { style }
            : undefined,
          attachment,
          campaign: campaign.trim() || undefined,
          title,
          source,
          variants: chosen.map((account) => ({
            account,
            text: value(f, account),
            at: iso(value(f, "at" + account)),
          })),
          schedule:
            (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
            "schedule",
        });
      }}
    >
      <div className="grid">
        <div className="box">
          <h2>{videoMode ? "Create AI video" : "New post"}</h2>
          {videoMode && (
            <>
              <p>
                Save drafts for your chosen accounts, then select Generate &amp;
                review to start a private video. You can edit the caption and
                time for each account.
              </p>
              <label>
                Production topic
                <select
                  value={videoTopic}
                  onChange={(e) => {
                    chooseVideo(e.target.value);
                    const t = topics.find((t) => t.id === e.target.value);
                    if (t) name(t.title);
                  }}
                >
                  <option value="">Create a new topic · Video and Post</option>
                  {topics
                    .filter((t) => t.format !== "Post")
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                </select>
              </label>
              {!videoTopic && (
                <label>
                  Video style
                  <select
                    value={style}
                    onChange={(e) =>
                      chooseStyle(e.target.value as typeof style)
                    }
                  >
                    <option>Color</option>
                    <option>Simple</option>
                    <option>Documentary</option>
                  </select>
                </label>
              )}
            </>
          )}
          {attachment && (
            <>
              <AssetContent {...preview} />
              <button type="button" onClick={() => attach(undefined)}>
                Remove media
              </button>
            </>
          )}
          <label>
            Campaign (optional)
            <input
              maxLength={80}
              list="campaigns"
              value={campaign}
              onChange={(e) => setCampaign(e.target.value)}
            />
          </label>
          <datalist id="campaigns">
            {Array.from(
              new Set(
                b.posts.flatMap((p) =>
                  p.campaign &&
                  b.accounts.some(
                    (a) => a.id === p.account && a.brand === brand,
                  )
                    ? [p.campaign]
                    : [],
                ),
              ),
            ).map((n) => (
              <option key={n}>{n}</option>
            ))}
          </datalist>
          {!videoMode && (
            <label>
              Source
              <select
                value={id}
                onChange={(e) => {
                  pick(e.target.value);
                  link(undefined);
                  note("");
                  write("");
                  name("");
                  check([]);
                }}
              >
                <option value="">
                  {source && !id
                    ? "Copied revision · " + source.kind
                    : "Standalone"}
                </option>
                {topics
                  .filter((t) => !attachment || t.id === attachment.topic)
                  .map((t) => (
                    <option value={t.id} key={t.id}>
                      {t.title}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {id && (
            <>
              <select
                aria-label="Output"
                value={kind}
                onChange={(e) => {
                  link(undefined);
                  format(e.target.value as OutputKind);
                }}
              >
                <option>Post</option>
                <option>Video</option>
              </select>
              {kind === "Video" && (
                <label>
                  <input
                    type="checkbox"
                    checked={combined}
                    onChange={(e) => {
                      link(undefined);
                      both(e.target.checked);
                    }}
                  />{" "}
                  Use approved Post as caption
                </label>
              )}
              <p>{info}</p>
            </>
          )}
          <label>
            Title
            <input
              required
              value={title}
              maxLength={videoMode && !videoTopic ? 160 : 250}
              onChange={(e) => name(e.target.value)}
            />
          </label>
          <label>
            Starting copy
            <textarea
              value={text}
              onChange={(e) => write(e.target.value)}
              placeholder="Copy for newly selected accounts"
            />
          </label>
          <label>
            Default time · MYT
            <input
              required
              type="datetime-local"
              value={at}
              onChange={(e) => time(e.target.value)}
            />
          </label>
        </div>
        <div className="box">
          <h2>Destinations</h2>
          <select
            aria-label="Brand"
            value={brand}
            onChange={(e) => {
              select(e.target.value);
              setCampaign("");
              check([]);
            }}
          >
            {b.brands.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
          <div className="line">
            {b.groups
              ?.filter((g) => g.brand === brand)
              .map((g) => (
                <button
                  key={g.name}
                  disabled={!!id && !source}
                  type="button"
                  onClick={() =>
                    check(
                      g.ids.filter((id) =>
                        b.accounts.some((a) => a.id === id && !a.paused),
                      ),
                    )
                  }
                >
                  {g.name}
                </button>
              ))}
          </div>
          <p>
            Each selection takes a copy of the starting text and time. Edit each
            version below.
          </p>
          {b.accounts
            .filter((a) => a.brand === brand)
            .map((a) => (
              <label className="destination" key={a.id}>
                <input
                  type="checkbox"
                  disabled={a.paused || (!!id && !source)}
                  checked={chosen.includes(a.id)}
                  onChange={(e) =>
                    check(
                      e.target.checked
                        ? [...chosen, a.id]
                        : chosen.filter((s) => s !== a.id),
                    )
                  }
                />{" "}
                {label(a)} {a.paused && "· Paused"}
              </label>
            ))}
          {!!chosen.length && (
            <button
              type="button"
              onClick={() => {
                const group = window.prompt("Name this account group");
                if (group)
                  save({ op: "group", name: group, brand, ids: chosen });
              }}
            >
              Save selection as group
            </button>
          )}
        </div>
      </div>
      <div className="grid">
        {chosen.map((k) => {
          const a = b.accounts.find((a) => a.id === k)!;
          return (
            <Variant
              key={k}
              a={a}
              text={videoMode && !text.trim() ? title : text}
              at={at}
              ask={ask}
              attached={attachment ? preview : undefined}
            />
          );
        })}
      </div>
      <div className="line">
        <button
          className={videoMode ? "primary" : ""}
          disabled={!chosen.length}
        >
          {videoMode ? "Save video drafts" : "Save drafts"}
        </button>
        {!videoMode && (
          <button
            disabled={!chosen.length}
            value="schedule"
            className="primary"
          >
            Schedule {chosen.length} reminders
          </button>
        )}
        <span>Nothing posts automatically.</span>
      </div>
    </form>
  );
}
function Variant({
  a,
  text,
  at,
  ask,
  attached,
}: {
  a: Account;
  text: string;
  at: string;
  ask: Ask;
  attached?: ReturnType<typeof useAsset>;
}) {
  const k = a.id,
    [caption, edit] = useState(text);
  const tags = Array.from(
    new Set(caption.toLowerCase().match(/[\p{L}][\p{L}\p{N}]{3,}/gu) ?? []),
  )
    .filter((w) => !caption.toLowerCase().includes("#" + w))
    .sort((a, b) => b.length - a.length)
    .slice(0, 4);
  return (
    <div className="box">
      <h3>
        <Platform network={a.network} /> {label(a)}
      </h3>
      <textarea
        name={k}
        required
        value={caption}
        onChange={(e) => edit(e.target.value)}
        aria-label={"Copy for " + a.name}
      />
      <input
        name={"at" + k}
        type="datetime-local"
        required
        defaultValue={at}
        aria-label={"Time for " + a.name}
      />
      <button
        type="button"
        onClick={(event) =>
          ask(
            "Adapt the following copy for " +
              networks[a.network] +
              " in " +
              a.language +
              ". Preserve factual claims. Return only the caption.\n" +
              value(new FormData(event.currentTarget.form!), k),
          )
        }
      >
        Suggest variant
      </button>
      <button
        type="button"
        onClick={() =>
          ask(
            "Suggest three relevant hashtags for " +
              networks[a.network] +
              " in " +
              a.language +
              ". Return only hashtags.\n" +
              caption,
          )
        }
      >
        Suggest hashtags
      </button>
      {tags.length > 0 && (
        <div className="line">
          Quick tags{" "}
          {tags.map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => edit(caption.trimEnd() + " #" + w)}
            >
              #{w}
            </button>
          ))}
        </div>
      )}
      <p>
        {Array.from(caption).length} characters · Approximate{" "}
        {networks[a.network]} preview
      </p>
      <article className={"variant " + a.network}>
        <b>{a.name}</b>
        {["facebook", "x"].includes(a.network) && <p>{caption}</p>}
        {(attached || ["instagram", "tiktok"].includes(a.network)) && (
          <div>
            {attached ? (
              attached.src ? (
                attached.movie ? (
                  <video
                    aria-label="Video preview"
                    src={attached.src}
                    controls
                    playsInline
                    preload="none"
                  />
                ) : (
                  <img src={attached.src} alt="Media in post" />
                )
              ) : attached.error ? (
                "Media unavailable"
              ) : (
                "Loading…"
              )
            ) : (
              "Add media when posting"
            )}
          </div>
        )}
        {!["facebook", "x"].includes(a.network) && <p>{caption}</p>}
      </article>
    </div>
  );
}
