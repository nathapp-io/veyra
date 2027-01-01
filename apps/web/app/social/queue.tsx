import { useState } from "react";
import type { Account, Delivery, SocialView } from "@veyra/contracts";
import { form, label, local, networks, value, type Save } from "./shared";
import { dayLabel, when } from "./dates";
import { ProductionActions, VideoProject } from "./video";
import { Attachment } from "./library";
import { blocked, ReadyLine, reminders, useReady } from "./ready";
import { DeliveryEditor, type DeliveryDrafts } from "./delivery-editor";

// Counts every active destination of a post, including those a filter hides.
function postedStatus(posts: Delivery[], plan: string) {
  const active = posts.filter(
    (p) => p.plan === plan && p.state !== "cancelled",
  );
  if (active.length < 2) return undefined;
  const done = active.filter((p) => p.state === "recorded").length;
  if (!done) return "Not posted yet";
  return done === active.length
    ? "Posted to all " + done
    : done + " of " + active.length + " posted";
}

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
  live: (p: Delivery, a: Account, media: string | undefined, notes: string[]) => void;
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
  const { ready: checks, before, again } = useReady(
    b,
    secret,
    filtered.some((p) => p.state !== "recorded" && p.state !== "cancelled"),
  );
  const ids = selection.version === b.version ? selection.ids : [];
  const [retryAt, time] = useState("");
  const canRetry = (p: Delivery) =>
    p.retryable &&
    p.state === "paused" &&
    !accountOf(p).paused &&
    !p.dispatch &&
    !b.stale.includes(p.id) &&
    !drafts.pending(p.id) &&
    !b.experiments?.some((e) =>
      e.cycles.some((c) => c.baseline.post === p.id || c.test.post === p.id),
    );
  const failed = filtered.filter(canRetry);
  const selected = filtered.filter((p) => ids.includes(p.id));
  const pendingSelection = selected.some((p) => drafts.pending(p.id));
  const ready =
    selected.length > 0 &&
    selected.every(canRetry) &&
    new Set(selected.map((p) => accountOf(p).brand)).size === 1 &&
    new Set(selected.map((p) => p.account)).size === selected.length;
  // Calendar preserves chronology. Posts groups linked destinations after filtering.
  const groups = new Map<string, Delivery[]>();
  for (const p of filtered) {
    const id = p.production?.topic ?? p.id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(p);
  }
  const [refresh, reset] = useState<Record<string, number>>({});
  const rows = calendar
    ? [...filtered].sort((a, b) => a.at.localeCompare(b.at))
    : [...groups.values()].flat();
  return (
    <>
      {failed.length > 0 && (
        <div className="box">
          <h3>Retry failed deliveries</h3>
          <p>
            Select one confirmed failure per active account within a brand. This
            creates manual reminders. Each live delivery requires new approval.
          </p>
          <div className="line">
            <button
              onClick={() =>
                select({
                  version: b.version,
                  ids: failed
                    .filter(
                      (p, i) =>
                        accountOf(p).brand === accountOf(failed[0]).brand &&
                        failed.findIndex((q) => q.account === p.account) === i,
                    )
                    .slice(0, 50)
                    .map((p) => p.id),
                })
              }
            >
              Select failures · {accountOf(failed[0]).brand}
            </button>
            <label>
              Retry time · MYT
              <input
                type="datetime-local"
                value={retryAt}
                onChange={(e) => time(e.target.value)}
              />
            </label>
            <button
              disabled={
                !ready ||
                !Number.isFinite(Date.parse(retryAt + "+08:00")) ||
                ids.length > 50
              }
              onClick={() => {
                if (
                  confirm(
                    "Schedule " +
                      ids.length +
                      " retry reminders for " +
                      retryAt.replace("T", " ") +
                      " MYT?\n" +
                      selected
                        .map((p) => label(accountOf(p)) + " · " + p.title)
                        .join("\n") +
                      "\nNo live approval will be reused.",
                  )
                )
                  save(
                    {
                      op: "retryFailed",
                      ids,
                      at: new Date(retryAt + "+08:00").toISOString(),
                      confirmed: true,
                    },
                    () => time(""),
                  );
              }}
            >
              Retry selected · {ids.length}
            </button>
          </div>
        </div>
      )}
      {!!ids.length && (
        <div className="line">
          <b>
            {ids.length} selected ·{" "}
            {selected
              .map((p) => {
                const a = accountOf(p);
                return a.brand + " / " + a.name;
              })
              .join(", ")}
          </b>
          {pendingSelection && (
            <p role="status">
              Resolve pending edits on selected posts before scheduling or
              canceling reminders.
            </p>
          )}
          {(["schedule", "pause", "cancel"] as const).map((op) => (
            <button
              key={op}
              disabled={
                (pendingSelection &&
                  !(
                    op === "pause" &&
                    selected.every((p) => p.state === "scheduled")
                  )) ||
                (op === "schedule" &&
                  selected.some(
                    (p) =>
                      p.retryable ||
                      (p.production && !p.production.cut) ||
                      b.stale.includes(p.id),
                  ))
              }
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
        const production = p.production?.topic;
        const title =
          (production && b.productionTitles?.[production]) || p.title;
        const linked = production ? groups.get(production)! : [];
        const lead = !!production && linked[0] === p;
        const actions = production && (
          <ProductionActions
            topicId={production}
            title={title}
            invalidate={() =>
              reset((prev) => ({
                ...prev,
                [production]: (prev[production] ?? 0) + 1,
              }))
            }
          />
        );
        const a = accountOf(p),
          date = local(p.at).slice(0, 10),
          open = !["recorded", "cancelled"].includes(p.state),
          editable = open && (!p.dispatch || p.dispatch.state === "queued"),
          stale = b.stale.includes(p.id),
          posted =
            !calendar && !production
              ? postedStatus(b.posts, p.plan)
              : undefined;
        return (
          <div
            key={p.id}
            className={production && !calendar ? "production-row" : undefined}
          >
            {lead && !calendar && (
              <div className="production-summary">
                <strong>
                  {title} · Shared video · {linked.length}{" "}
                  {linked.length === 1 ? "destination" : "destinations"} in view
                </strong>
                <span>
                  {
                    linked.filter(
                      (q) => q.production?.cut && !b.stale.includes(q.id),
                    ).length
                  }{" "}
                  of {linked.length}{" "}
                  {linked.length === 1 ? "version" : "versions"} reviewed · Each
                  account needs separate approval
                </span>
                <span>
                  Review the script and cut once for all linked accounts.
                </span>
                {actions}
              </div>
            )}
            {calendar &&
              (!i || local(rows[i - 1].at).slice(0, 10) !== date) && (
                <h2 className="day">{dayLabel(p.at)}</h2>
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
                <b>{when(p.at)}</b>
                <span>
                  {a.brand} / {label(a)}
                </span>
                <span className="pill">
                  {p.dispatch
                    ? "Live · " + p.dispatch.state
                    : stale
                      ? "Source needs review"
                      : p.retryable
                        ? "Delivery failed"
                        : due(p)
                          ? "Due now"
                          : p.state}
                </span>
              </div>
              <h3 id={"post-" + p.id} tabIndex={-1}>
                {p.title}
              </h3>
              {p.auto && (
                <span className="prepared">
                  Prepared by Veyra{!p.auto.read && " · Not read yet"}
                </span>
              )}
              {drafts.get(p.id).baseline && (
                <p>
                  Save or discard edits in Manage post before changing delivery.
                </p>
              )}
              {drafts.get(p.id).rendition && (
                <p>
                  Approve or discard video changes before changing delivery.
                </p>
              )}
              {p.campaign && <span>Campaign · {p.campaign}</span>}
              {calendar && actions}
              {p.production && (
                <VideoProject
                  key={JSON.stringify([p.production, p.state])}
                  drafts={drafts}
                  generation={refresh[p.production.topic] ?? 0}
                  p={p}
                  account={a}
                  stale={stale}
                  secret={secret}
                  save={save}
                />
              )}
              {p.attachment && (
                <Attachment file={p.attachment} secret={secret} />
              )}
              {posted && <span>{posted}</span>}
              <p>{p.text}</p>
              {p.auto && !p.auto.read && open && (
                <>
                  {a.language !== "English" && (
                    <p>
                      Someone who reads {a.language} should check the wording.
                    </p>
                  )}
                  <div className="line">
                    <button
                      aria-label={
                        "Mark as read: " + p.title + " for " + label(a)
                      }
                      onClick={() =>
                        save({ op: "read", id: p.id }, () =>
                          // The button goes, and with a filter the whole post.
                          requestAnimationFrame(() =>
                            (
                              document.getElementById("post-" + p.id) ??
                              document.querySelector<HTMLElement>(
                                '[aria-label="Status filter"]',
                              )
                            )?.focus(),
                          ),
                        )
                      }
                    >
                      Mark as read
                    </button>
                  </div>
                </>
              )}
              {open && (
                <ReadyLine
                  post={p}
                  account={a}
                  ready={checks}
                  before={before}
                  again={again}
                  pending={drafts.pending(p.id)}
                  drafts={drafts}
                  save={save}
                />
              )}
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
                      Download caption (.txt)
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
                  Latest · {when(p.latest.at)} · {p.latest.likes ?? "—"} likes ·{" "}
                  {p.latest.comments ?? "—"} comments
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
                        reminders(checks, p.id),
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
                    <button
                      aria-describedby={"held-" + p.id}
                      disabled={drafts.pending(p.id) || blocked(checks, p.id)}
                    >
                      Review live publishing
                    </button>
                    {blocked(checks, p.id) && (
                      <span id={"held-" + p.id}>
                        {checks === null
                          ? "Waiting for the checks."
                          : checks === "failed"
                            ? "The checks could not be read."
                            : "First fix what Ready to post lists."}
                      </span>
                    )}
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
                    {when(e.at)} · {e.action}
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
