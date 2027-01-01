import { useEffect, useRef, useState } from "react";
import type {
  Delivery,
  SocialAsset,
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
  request,
  value,
  type Save,
  type Ask,
} from "./shared";

import { AssetContent, useAsset } from "./library";
import { AccountCard } from "./account-card";
import {
  VersionsDialog,
  versionWarnings,
  type WaitingVersion,
} from "./versions";
export function Composer({
  b,
  initial,
  onBrand,
  onAccounts,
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
  onBrand: (brand: string) => void;
  onAccounts: (ids: string[]) => void;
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
  useEffect(() => onAccounts(chosen), [chosen, onAccounts]);
  useEffect(() => onBrand(brand), [brand, onBrand]);
  // Only chosen accounts render form controls and enter the save request.
  const [variants, setVariants] = useState<
    Record<string, { caption: string; at: string }>
  >({});
  // Versions wait beside the captions and never replace one by themselves.
  const [versions, setVersions] = useState<Record<string, WaitingVersion>>(
    {},
  );
  // Captions the creator typed in, unlike ones that hold copy or a version.
  const [edited, setEdited] = useState<Record<string, true>>({});
  const [used, setUsed] = useState<
    Record<
      string,
      { before: string; edited: boolean; version: WaitingVersion }
    >
  >({});
  const [asking, askVersions] = useState(false);
  const writeButton = useRef<HTMLButtonElement>(null);
  const ready = useRef<HTMLParagraphElement>(null);
  const [arrived, arrive] = useState(0);
  // Once the review is gone, because nothing behind a modal can take focus.
  const returning = useRef(false);
  useEffect(() => {
    if (!asking && returning.current) writeButton.current?.focus();
    returning.current = false;
  }, [asking]);
  useEffect(() => {
    if (arrived) ready.current?.focus();
  }, [arrived]);
  function clearDestinations() {
    setVariants({});
    setVersions({});
    setUsed({});
    setEdited({});
  }
  const without = <T,>(all: Record<string, T>, id: string) =>
    Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));
  const setCaption = (id: string, caption: string) =>
    setVariants((prev) => ({ ...prev, [id]: { ...prev[id]!, caption } }));
  const edit = (id: string) => setEdited((prev) => ({ ...prev, [id]: true }));
  function apply(id: string) {
    const version = versions[id];
    if (!version || version.text === null) return;
    setUsed((prev) => ({
      ...prev,
      [id]: { before: variants[id]!.caption, edited: !!edited[id], version },
    }));
    setEdited((prev) => without(prev, id));
    setVersions((prev) => without(prev, id));
    setCaption(id, version.text);
  }
  function undo(id: string) {
    const { before, edited: typed, version } = used[id]!;
    if (typed) setEdited((prev) => ({ ...prev, [id]: true }));
    setUsed((prev) => without(prev, id));
    setVersions((prev) => ({ ...prev, [id]: version }));
    setCaption(id, before);
  }
  function chooseAccounts(ids: string[]) {
    setVariants((previous) => {
      const next = { ...previous };
      for (const k of ids)
        next[k] ??= { caption: videoMode && !text.trim() ? title : text, at };
      return next;
    });
    check(ids);
  }
  function replaceSource() {
    return (
      (!title && !text && !Object.keys(variants).length) ||
      confirm(
        "Changing the source replaces the title, copy and destination edits. Continue?",
      )
    );
  }
  const unavailable = chosen.some(
    (k) =>
      !b.accounts.some((a) => a.id === k && !a.paused && a.brand === brand),
  );
  const [topics, list] = useState<Topic[]>(),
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
    if (!id || !topics) return;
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
    clearDestinations();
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
  const targets = chosen.flatMap(
    (id) => b.accounts.find((a) => a.id === id) ?? [],
  );
  const waiting = targets.filter((a) => versions[a.id]?.text != null);
  const clean = waiting
    .filter((a) => !versionWarnings(a, versions[a.id]!, text).length)
    .map((a) => a.id);
  const blocked = !b.model
    ? "Versions need a configured model."
    : !text.trim()
      ? "Write the starting copy first."
      : targets.length > 6
        ? "Choose at most 6 accounts to write versions."
        : unavailable
          ? "Exclude unavailable accounts first."
          : "";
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
          // A copy keeps the description while it keeps the image.
          alt:
            attachment &&
            copy?.alt?.of === "file:" + attachment.topic + ":" + attachment.asset
              ? copy.alt.text
              : undefined,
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
                    const t = topics?.find((t) => t.id === e.target.value);
                    const previous = topics?.find((t) => t.id === videoTopic);
                    if (t && (!title.trim() || title === previous?.title))
                      name(t.title);
                  }}
                >
                  <option value="">Create a new topic · Video and Post</option>
                  {(topics ?? [])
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
                  if (!replaceSource()) return;
                  pick(e.target.value);
                  link(undefined);
                  note("");
                  write("");
                  name("");
                  check([]);
                  clearDestinations();
                }}
              >
                {id && !topics?.some((t) => t.id === id) && (
                  <option value={id} disabled>
                    {topics || info ? "Topic unavailable" : "Loading topic…"}
                  </option>
                )}
                <option value="">
                  {source && !id
                    ? "Copied revision · " + source.kind
                    : "Standalone"}
                </option>
                {(topics ?? [])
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
                  if (!replaceSource()) return;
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
                      if (!replaceSource()) return;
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
              disabled={!!id && !source}
              onChange={(e) => name(e.target.value)}
            />
          </label>
          <label>
            Starting copy
            <textarea
              value={text}
              disabled={!!id && !source}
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
              if (
                (campaign || Object.keys(variants).length) &&
                !confirm(
                  "Changing brand clears this campaign and its destination edits. Continue?",
                )
              )
                return;
              select(e.target.value);
              setCampaign("");
              check([]);
              clearDestinations();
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
                    chooseAccounts(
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
            New destinations copy the starting text and time. Reselecting a
            destination restores its edits.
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
                    chooseAccounts(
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
      {!!chosen.length && (
        <div className="versions-bar">
          <button
            type="button"
            ref={writeButton}
            disabled={!!blocked}
            onClick={() => askVersions(true)}
          >
            Write versions with AI
          </button>
          {blocked && <p>{blocked}</p>}
          <p role="status" ref={ready} tabIndex={-1}>
            {waiting.length > 0 &&
              waiting.length +
                (waiting.length === 1 ? " version" : " versions") +
                " to review. Nothing is saved yet."}
          </p>
          {waiting.length > 0 && (
            <p>
              Ask someone who reads the language to check Malay and Chinese
              wording.
            </p>
          )}
          {clean.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (
                  clean.some((id) => edited[id]) &&
                  !confirm(
                    "Replace captions you edited? Each one can be undone.",
                  )
                )
                  return;
                clean.forEach(apply);
                ready.current?.focus();
              }}
            >
              Use all
            </button>
          )}
        </div>
      )}
      {asking && (
        <VersionsDialog
          title={title}
          text={text}
          accounts={targets}
          secret={secret}
          onClose={() => {
            returning.current = true;
            askVersions(false);
          }}
          onVersions={(next) => {
            askVersions(false);
            // An empty answer never replaces a usable version still waiting.
            const kept = next.filter(
              (v) => v.text !== null || versions[v.account]?.text == null,
            );
            const language = (id: string) =>
              targets.find((a) => a.id === id)?.language ?? "";
            setVersions((prev) => ({
              ...prev,
              ...Object.fromEntries(
                kept.map((v) => [
                  v.account,
                  { ...v, copy: text, language: language(v.account) },
                ]),
              ),
            }));
            // Undo would put the older version back over the new one.
            setUsed((prev) =>
              kept.reduce((all, v) => without(all, v.account), prev),
            );
            arrive((n) => n + 1);
          }}
        />
      )}
      <div className="account-cards">
        {chosen.map((k) => {
          const a = b.accounts.find((a) => a.id === k);
          if (!a) return null;
          return (
            <AccountCard
              key={k}
              a={a}
              draft={variants[k]!}
              update={(draft) => {
                if (draft.caption !== variants[k]!.caption) edit(k);
                setVariants((prev) => ({ ...prev, [k]: draft }));
              }}
              setCaption={(caption) => {
                edit(k);
                setCaption(k, caption);
              }}
              reset={() => {
                setEdited((prev) => without(prev, k));
                setVariants((prev) => ({
                  ...prev,
                  [k]: {
                    caption: videoMode && !text.trim() ? title : text,
                    at,
                  },
                }));
              }}
              ask={ask}
              version={versions[k]}
              copy={text}
              onUse={() => apply(k)}
              onDismiss={() => setVersions((prev) => without(prev, k))}
              onUndo={
                used[k] && used[k].version.text === variants[k]?.caption
                  ? () => undo(k)
                  : undefined
              }
              attached={attachment ? preview : undefined}
            />
          );
        })}
      </div>
      {!!chosen.length && (
        <p>
          Destinations · {brand} /{" "}
          {chosen
            .map((id) => b.accounts.find((a) => a.id === id)?.name)
            .join(", ")}
        </p>
      )}
      <div className="line">
        <button
          className={videoMode ? "primary" : ""}
          disabled={!chosen.length || unavailable}
        >
          {videoMode ? "Save video drafts" : "Save drafts"}
        </button>
        {!videoMode && (
          <button
            disabled={!chosen.length || unavailable}
            value="schedule"
            className="primary"
          >
            Schedule {chosen.length} reminders
          </button>
        )}
        {unavailable && (
          <p role="alert">
            Review unavailable destinations before saving.{" "}
            <button
              type="button"
              onClick={() =>
                check(
                  chosen.filter((k) =>
                    b.accounts.some(
                      (a) => a.id === k && !a.paused && a.brand === brand,
                    ),
                  ),
                )
              }
            >
              Exclude unavailable accounts
            </button>
          </p>
        )}
        <span>Nothing posts automatically.</span>
      </div>
    </form>
  );
}
