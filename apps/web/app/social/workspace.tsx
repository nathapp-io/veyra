import { useState } from "react";
import type { Account, Delivery, SocialView } from "@veyra/contracts";
import { label, local, iso, form, value, type Save } from "./shared";
import { clock, weekRange, when } from "./dates";
import { BatchPlanner, Compare } from "./campaign-tools";
import { monday } from "./performance";
import { Platform } from "./demo/visuals";

type Scope = { accounts: Account[]; posts: Delivery[] };
function summarize(posts: Delivery[]) {
  const recorded = posts.filter((p) => p.state === "recorded");
  const results = recorded.flatMap((p) =>
    p.metrics.filter(
      (m) => m.hours === 24 && m.details?.promotion === "Organic",
    ),
  );
  return {
    recorded: recorded.length,
    measured: results.length,
    views: results.reduce((s, m) => s + m.views, 0),
  };
}
export function Overview({
  accounts,
  posts,
  b,
  now,
  open,
}: {
  b: SocialView;
  now: number;
  open: (
    tab: "Posts" | "Calendar" | "Analytics" | "Accounts" | "Inbox",
    state?: string,
  ) => void;
} & Scope) {
  const visible = new Set(accounts.map((a) => a.id));
  const upcoming = posts
    .filter((p) => p.state === "scheduled")
    .sort((a, c) => a.at.localeCompare(c.at));
  const due = upcoming.filter(
    (p) => !p.dispatch && !b.stale.includes(p.id) && Date.parse(p.at) <= now,
  );
  const future = upcoming.filter((p) => Date.parse(p.at) > now);
  const stats = summarize(posts);
  return (
    <>
      <div className="grid stats">
        <button onClick={() => open("Posts", "draft")}>
          Drafts
          <strong>{posts.filter((p) => p.state === "draft").length}</strong>
        </button>
        <button onClick={() => open("Posts", "due")}>
          Due now<strong>{due.length}</strong>
        </button>
        <button onClick={() => open("Calendar")}>
          Upcoming<strong>{future.length}</strong>
        </button>
        <button onClick={() => open("Inbox")}>
          Open conversations
          <strong>
            {b.inbox.filter((t) => !t.closed && visible.has(t.account)).length}
          </strong>
        </button>
      </div>
      <div className="grid overview">
        <section className="box">
          <h2>Next on the calendar</h2>
          {!future.length && (
            <p>No upcoming posts. Choose New post to set a reminder.</p>
          )}
          {future.slice(0, 5).map((p) => {
            const a = accounts.find((a) => a.id === p.account)!;
            return (
              <div className="work-row" key={p.id}>
                <Platform network={a.network} />
                <div>
                  <b>{p.title}</b>
                  <p>
                    {a.name} · {when(p.at)}
                  </p>
                </div>
                <small>
                  {b.stale.includes(p.id)
                    ? "Review source"
                    : (p.dispatch?.state ?? "Manual")}
                </small>
              </div>
            );
          })}
          <button onClick={() => open("Calendar")}>Open calendar →</button>
          {posts.some((p) => p.state === "draft") && (
            <>
              <h2>Drafts to review</h2>
              {posts
                .filter((p) => p.state === "draft")
                .slice(0, 5)
                .map((p) => {
                  const a = accounts.find((a) => a.id === p.account)!;
                  return (
                    <div key={p.id} className="work-row">
                      <Platform network={a.network} />
                      <div>
                        <b>{p.title}</b>
                        <p>
                          {a.name} · {a.language}
                        </p>
                      </div>
                      <small>{p.campaign ?? "Draft"}</small>
                    </div>
                  );
                })}
              <button onClick={() => open("Posts", "draft")}>
                Review drafts →
              </button>
            </>
          )}
        </section>
        <section className="box">
          <h2>Organic performance</h2>
          <strong>
            {stats.measured ? stats.views.toLocaleString("en-US") : "—"} views
          </strong>
          <p>
            First 24 hours · {stats.measured} measured of {stats.recorded}{" "}
            recorded posts across all dates
          </p>
          <button onClick={() => open("Analytics")}>
            Review performance →
          </button>
          <h2>Account health</h2>
          {accounts.map((a) => {
            const rows = posts.filter((p) => p.account === a.id);
            const issues = rows.filter(
              (p) =>
                b.stale.includes(p.id) ||
                p.dispatch?.state === "uncertain" ||
                p.state === "paused",
            ).length;
            return (
              <div className="work-row" key={a.id}>
                <Platform network={a.network} />
                <div>
                  <b>{a.name}</b>
                  <p>
                    {a.brand} · {a.language}
                  </p>
                </div>
                <small>
                  {a.paused
                    ? "Paused"
                    : issues
                      ? issues + " to review"
                      : "Active"}
                </small>
              </div>
            );
          })}
          <button onClick={() => open("Accounts")}>Manage accounts →</button>
        </section>
      </div>
    </>
  );
}

export function Campaigns({
  createVideo,
  b,
  now,
  accounts,
  posts,
  save,
  open,
}: Scope & {
  b: SocialView;
  now: number;
  save: Save;
  open: (brand: string, name: string) => void;
  createVideo: (brand: string, name: string) => void;
}) {
  const brands = Array.from(new Set(accounts.map((a) => a.brand)));
  const [brand, choose] = useState(brands[0] ?? "");
  const eligible = posts.filter((p) =>
    accounts.some((a) => a.id === p.account && a.brand === brand),
  );
  const names = Array.from(
    new Set(eligible.flatMap((p) => (p.campaign ? [p.campaign] : []))),
  );
  return (
    <>
      <div className="line">
        <h2>Campaigns</h2>
        <label>
          Campaign brand
          <select value={brand} onChange={(e) => choose(e.target.value)}>
            {brands.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      <BatchPlanner
        key={"batch" + brand}
        accounts={accounts.filter((a) => a.brand === brand)}
        save={save}
        now={now}
      />
      <Compare
        key={brand}
        names={names}
        accounts={accounts.filter((a) => a.brand === brand)}
        posts={eligible}
        now={now}
      />
      <div className="grid">
        <div className="box">
          <h2>Campaign posts</h2>
          {!names.length && (
            <p>Select posts and enter a name to create a campaign.</p>
          )}
          {names.map((name) => {
            const group = eligible.filter((p) => p.campaign === name),
              stats = summarize(group);
            return (
              <article key={name} className="campaign-card">
                <h3>{name}</h3>
                <p>
                  {new Set(group.map((p) => p.account)).size} accounts ·{" "}
                  {stats.recorded} of {group.length} recorded ·{" "}
                  {group.filter((p) => p.state === "scheduled").length}{" "}
                  scheduled
                </p>
                <p>
                  {stats.measured ? stats.views.toLocaleString("en-US") : "—"}{" "}
                  organic views in the first 24 hours · {stats.measured}{" "}
                  measured
                </p>
                <button onClick={() => open(brand, name)}>
                  View campaign posts
                </button>
                <button onClick={() => createVideo(brand, name)}>
                  Add AI video
                </button>
              </article>
            );
          })}
        </div>
        <form
          className="box"
          key={brand + b.version}
          onSubmit={form((f) => {
            const name = value(f, "campaign").trim();
            const ids = f.getAll("posts").map(String);
            if (!ids.length) return alert("Select at least one post.");
            if (name || confirm("Remove selected posts from their campaigns?"))
              save({ op: "campaign", name: name || null, ids });
          })}
        >
          <h2>Organize posts</h2>
          <label>
            Campaign name
            <input
              name="campaign"
              maxLength={80}
              list="campaign-names"
              placeholder="New or existing name"
            />
          </label>
          <datalist id="campaign-names">
            {names.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </datalist>
          <p>
            Each post belongs to one campaign. Leave the name blank to remove
            selected posts. Delivery times stay unchanged.
          </p>
          <div className="scroll-list">
            {eligible.map((p) => (
              <label key={p.id}>
                <input type="checkbox" name="posts" value={p.id} /> {p.title} ·{" "}
                {label(accounts.find((a) => a.id === p.account)!)} ·{" "}
                {p.campaign ?? "Unassigned"}
              </label>
            ))}
          </div>
          <button disabled={!eligible.length} className="primary">
            Update selected posts
          </button>
        </form>
      </div>
    </>
  );
}

const shift = (s: string, n: number) =>
  new Date(Date.parse(s) + n * 86400000).toISOString().slice(0, 10);
export function Calendar({
  b,
  posts,
  save,
  now,
  dirty,
}: {
  b: SocialView;
  posts: Delivery[];
  save: Save;
  now: number;
  dirty: (id: string) => boolean;
}) {
  const [week, set] = useState(() =>
    monday(new Date(now || Date.now()).toISOString()),
  );
  const [target, pick] = useState<{
    id: string;
    at: string;
    version: number;
  }>();
  const selected = posts.find((p) => p.id === target?.id);
  const locked = new Set(
    b.experiments?.flatMap((e) =>
      e.cycles.flatMap((c) => [c.baseline.post, c.test.post]),
    ),
  );
  const canMove = (p: Delivery) =>
    !p.dispatch &&
    !locked.has(p.id) &&
    !dirty(p.id) &&
    !b.stale.includes(p.id) &&
    ["draft", "scheduled"].includes(p.state) &&
    !b.accounts.find((a) => a.id === p.account)?.paused;
  function move(p: Delivery, date: string) {
    if (canMove(p))
      pick({ id: p.id, at: date + local(p.at).slice(10), version: b.version });
  }
  return (
    <section className="box week-calendar">
      <div className="line">
        <button onClick={() => set(shift(week, -7))}>← Previous</button>
        <h2>{weekRange(week)}</h2>
        <button onClick={() => set(shift(week, 7))}>Next →</button>
        <button
          onClick={() => set(monday(new Date(now || Date.now()).toISOString()))}
        >
          Today
        </button>
      </div>
      <p>
        Drag to a day or select a draft or reminder to change its date and time.
        Confirm before saving. Live, paused, stale, edited and experimental
        posts are locked.
      </p>
      <div className="week-grid">
        {Array.from({ length: 7 }, (_, i) => {
          const date = shift(week, i);
          return (
            <div
              key={date}
              data-day={date}
              className="week-day"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const p = posts.find(
                  (p) =>
                    p.id ===
                    e.dataTransfer.getData("application/x-veyra-reminder"),
                );
                if (p) move(p, date);
              }}
            >
              <b>
                {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][i]} ·{" "}
                {date.slice(8)}
              </b>
              {posts
                .filter(
                  (p) =>
                    local(p.at).startsWith(date) && p.state !== "cancelled",
                )
                .sort((a, c) => a.at.localeCompare(c.at))
                .map((p) => {
                  const account = b.accounts.find((a) => a.id === p.account)!;
                  return (
                    <button
                      key={p.id}
                      disabled={!canMove(p)}
                      draggable={canMove(p)}
                      onDragStart={(e) =>
                        e.dataTransfer.setData(
                          "application/x-veyra-reminder",
                          p.id,
                        )
                      }
                      onClick={() => move(p, date)}
                    >
                      <span>
                        <Platform network={account.network} />
                        {clock(p.at)}
                      </span>
                      {p.title}
                      <small>
                        {account.name} · {p.state}
                      </small>
                    </button>
                  );
                })}
            </div>
          );
        })}
      </div>
      {selected && target && (
        <div className="move-row">
          <label>
            New time for {selected.title} · MYT
            <input
              type="datetime-local"
              value={target.at}
              onChange={(e) => pick({ ...target, at: e.target.value })}
            />
          </label>
          {target.version !== b.version && (
            <p role="alert">The board changed. Select the post again.</p>
          )}
          <button
            className="primary"
            disabled={
              !target.at || target.version !== b.version || !canMove(selected)
            }
            onClick={() =>
              save({ op: "move", id: selected.id, at: iso(target.at) }, () => {
                set(monday(iso(target.at)));
                pick(undefined);
              })
            }
          >
            Confirm move
          </button>
          <button onClick={() => pick(undefined)}>Discard move</button>
        </div>
      )}
    </section>
  );
}
