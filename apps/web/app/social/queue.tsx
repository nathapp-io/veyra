import { useState } from "react";
import type { Account, Delivery, SocialView } from "@veyra/contracts";
import { form, label, local, networks, value, type Save } from "./shared";
import { Attachment } from "./library";
import { DeliveryEditor, type DeliveryDrafts } from "./delivery-editor";

export function Queue({
  filtered,
  save,
  compose,
  accountOf,
  due,
  b,
  calendar,
  live,
  drafts,
  secret,
}: {
  secret: string;
  drafts: DeliveryDrafts;
  live: (p: Delivery, a: Account, media?: string) => void;
  filtered: Delivery[];
  save: Save;
  compose: (p: Delivery) => void;
  accountOf: (p: Delivery) => Account;
  due: (p: Delivery) => boolean;
  b: SocialView;
  calendar: boolean;
}) {
  const [selection, select] = useState<{ version: number; ids: string[] }>({
    version: b.version,
    ids: [],
  });
  const ids = selection.version === b.version ? selection.ids : [];
  const rows = calendar
    ? [...filtered].sort((a, b) => a.at.localeCompare(b.at))
    : filtered;
  return (
    <>
      {!!ids.length && (
        <div className="line">
          <b>{ids.length} selected</b>
          {(["schedule", "pause", "cancel"] as const).map((op) => (
            <button
              key={op}
              onClick={() => {
                if (op !== "cancel" || confirm("Cancel these reminders?"))
                  save({ op, ids });
              }}
            >
              {op === "schedule"
                ? "Schedule reminders"
                : op === "pause"
                  ? "Pause"
                  : "Cancel reminders"}
            </button>
          ))}
        </div>
      )}
      {rows.map((p, i) => {
        const a = accountOf(p),
          date = local(p.at).slice(0, 10),
          open = !["recorded", "cancelled"].includes(p.state),
          editable = open && (!p.dispatch || p.dispatch.state === "queued"),
          stale = b.stale.includes(p.id);
        return (
          <div key={p.id}>
            {calendar &&
              (!i || local(rows[i - 1].at).slice(0, 10) !== date) && (
                <h2 className="day">{date}</h2>
              )}
            <div className="box">
              <div className="line">
                {editable && (
                  <input
                    type="checkbox"
                    aria-label={"Select " + p.title + " " + a.name}
                    checked={ids.includes(p.id)}
                    onChange={(e) =>
                      select({
                        version: b.version,
                        ids: e.target.checked
                          ? [...ids, p.id]
                          : ids.filter((id) => id !== p.id),
                      })
                    }
                  />
                )}
                <b>{local(p.at).replace("T", " ")}</b>
                <span>
                  {a.brand} / {label(a)}
                </span>
                <span className="pill">
                  {p.dispatch
                    ? "Live · " + p.dispatch.state
                    : stale
                      ? "Source needs review"
                      : due(p)
                        ? "Due now"
                        : p.state}
                </span>
              </div>
              <h3>{p.title}</h3>
              {p.campaign && <span>Campaign · {p.campaign}</span>}
              {p.attachment && (
                <Attachment file={p.attachment} secret={secret} />
              )}
              {!calendar &&
                filtered.filter((q) => q.plan === p.plan).length > 1 && (
                  <span>
                    {
                      filtered.filter(
                        (q) => q.plan === p.plan && q.state === "recorded",
                      ).length
                    }{" "}
                    of {filtered.filter((q) => q.plan === p.plan).length}{" "}
                    destinations recorded in this view
                  </span>
                )}
              <p>{p.text}</p>
              <div className="line">
                {p.source && (
                  <a
                    href={"/?topic=" + encodeURIComponent(p.source.topic)}
                    target="_blank"
                    rel="noopener"
                  >
                    Open {p.source.kind} ↗
                  </a>
                )}
                {p.url && (
                  <a href={p.url} rel="noopener noreferrer" target="_blank">
                    {p.remoteId
                      ? "Provider link"
                      : p.imported
                        ? "Imported link"
                        : "Reported link"}{" "}
                    ↗
                  </a>
                )}
                <button onClick={() => compose(p)}>Duplicate</button>
                {open && !p.dispatch && !stale && !a.paused && (
                  <>
                    <a
                      download={a.network + "-caption.txt"}
                      href={
                        "data:text/plain;charset=utf-8," +
                        encodeURIComponent(p.text)
                      }
                    >
                      Save caption
                    </a>
                    <a
                      href={"https://www." + a.network + ".com/"}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open {networks[a.network]} ↗
                    </a>
                  </>
                )}
              </div>
              {p.latest && (
                <p>
                  Latest · {local(p.latest.at)} · {p.latest.likes ?? "—"} likes
                  · {p.latest.comments ?? "—"} comments
                </p>
              )}
              {b.live &&
                !p.attachment &&
                p.source?.kind ===
                  (a.network === "instagram" ? "Video" : "Post") &&
                !a.paused &&
                !stale &&
                p.state === "scheduled" &&
                !p.dispatch &&
                !due(p) &&
                a.network !== "tiktok" && (
                  <form
                    className="line"
                    onSubmit={form((f) =>
                      live(
                        p,
                        a,
                        a.network === "instagram"
                          ? value(f, "media")
                          : undefined,
                      ),
                    )}
                  >
                    {a.network === "instagram" && (
                      <input
                        required
                        type="url"
                        name="media"
                        value={drafts.get(p.id).media ?? ""}
                        onChange={(e) =>
                          drafts.update(p.id, { media: e.target.value })
                        }
                        placeholder="Approved Reel URL on configured media origin"
                      />
                    )}
                    <button>Review live publishing</button>
                  </form>
                )}
              {(editable || p.dispatch?.state === "uncertain") && (
                <DeliveryEditor
                  post={p}
                  posts={b.posts}
                  drafts={drafts}
                  save={save}
                />
              )}
              <details>
                <summary>History</summary>
                {p.history.map((e, i) => (
                  <p key={i}>
                    {local(e.at).replace("T", " ")} · {e.action}
                  </p>
                ))}
              </details>
            </div>
          </div>
        );
      })}
    </>
  );
}
