"use client";
import { useEffect, useMemo, useState } from "react";
import type { Network } from "@veyra/contracts";
import { form, networks, value } from "../shared";
import {
  hour,
  day,
  localTime,
  toTime,
  initial,
  simulate,
  replay,
  platforms,
  metrics,
  totals,
  comment,
  recommend,
  rewrite,
  type Action,
  type Channel,
  type Simulation,
  type Scenario,
} from "./simulation";
import "../social.css";
import "./demo.css";

const storage = "veyra.social.demo.v1";
const tabs = [
  "Publish",
  "Analytics",
  "Comments",
  "Accounts",
  "Go live checklist",
] as const;
const title = (a: Channel) => networks[a.network] + " · " + a.name;
const time = (n: number) => localTime(n).replace("T", " ");
const number = (n: number) => n.toLocaleString("en-US");
function Dashboard({ b }: { b: Simulation }) {
  const [windowHours, setWindow] = useState(24);
  const [filter, setFilter] = useState(0);
  const [include, samples] = useState(true);
  const posts = b.posts.filter(
    (p) => (include || !p.sample) && (!filter || p.account === filter),
  );
  const sum = totals(posts, b.now, windowHours);
  const rows = platforms
    .map((network) => {
      const ids = b.accounts
        .filter((a) => a.network === network && (!filter || a.id === filter))
        .map((a) => a.id);
      return {
        network,
        ids,
        ...totals(
          posts.filter((p) => ids.includes(p.account)),
          b.now,
          windowHours,
        ),
      };
    })
    .filter((r) => r.ids.length);
  const max = Math.max(1, ...rows.map((r) => r.views));
  return (
    <section>
      <div className="box">
        <h2>Performance by platform</h2>
        <div className="line">
          <select
            aria-label="Analytics account"
            value={filter}
            onChange={(e) => setFilter(Number(e.target.value))}
          >
            <option value={0}>All demo accounts</option>
            {b.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {title(a)}
              </option>
            ))}
          </select>
          <select
            aria-label="Analytics window"
            value={windowHours}
            onChange={(e) => setWindow(Number(e.target.value))}
          >
            <option value={24}>First 24 hours</option>
            <option value={168}>First 7 days</option>
          </select>
          <label>
            <input
              type="checkbox"
              checked={include}
              onChange={(e) => samples(e.target.checked)}
            />{" "}
            Include sample history
          </label>
        </div>
        <div className="demo-numbers">
          {[
            ["Views", number(sum.views)],
            [
              "Engagement",
              sum.rate === undefined ? "—" : sum.rate.toFixed(2) + "%",
            ],
            ["Comments", number(sum.comments)],
            ["Follows", "+" + number(sum.follows)],
          ].map(([label, n]) => (
            <div key={label}>
              <span>{label}</span>
              <strong>{n}</strong>
            </div>
          ))}
        </div>
        <p>
          {sum.count} completed {sum.count === 1 ? "post" : "posts"} · Likes and
          comments divided by views. Each view is counted per post. Advance the
          clock to finish the selected window.
        </p>
        {rows.map((r) => (
          <div key={r.network} className="demo-bar">
            <div className="line">
              <b>{networks[r.network]}</b>
              <span>
                {r.count} {r.count === 1 ? "post" : "posts"} · {number(r.views)}{" "}
                views
              </span>
            </div>
            <div className="track">
              <div style={{ width: (r.views / max) * 100 + "%" }} />
            </div>
            <span>
              {r.rate === undefined
                ? "Awaiting data"
                : r.rate.toFixed(2) +
                  "% engagement · " +
                  number(r.likes) +
                  " likes · " +
                  number(r.comments) +
                  " comments · +" +
                  r.follows +
                  " followers"}
            </span>
          </div>
        ))}
      </div>
      <div className="box">
        <h2>Top posts</h2>
        {posts
          .filter(
            (p) =>
              p.published !== undefined &&
              p.published + windowHours * hour <= b.now,
          )
          .sort(
            (a, c) =>
              metrics(c, b.now, windowHours).views -
              metrics(a, b.now, windowHours).views,
          )
          .slice(0, 5)
          .map((p) => (
            <div key={p.id}>
              <b>{p.copy}</b>
              <p>
                {title(b.accounts[p.account - 1])} ·{" "}
                {number(metrics(p, b.now, windowHours).views)} views
              </p>
            </div>
          ))}
        {!sum.count && <p>No completed windows yet.</p>}
      </div>
    </section>
  );
}

export default function Demo() {
  const [session, set] = useState<{ b: Simulation; log: Action[] }>();
  const [tab, go] = useState<(typeof tabs)[number]>("Publish");
  const [ids, select] = useState([1]);
  const [copy, write] = useState("");
  const [at, schedule] = useState("");
  const [scenario, choose] = useState<Scenario>("normal");
  const [error, warn] = useState("");
  const [local, persist] = useState(true);
  const [all, history] = useState(false);
  const [network, platform] = useState<Network>("instagram");
  useEffect(() => {
    try {
      const log = JSON.parse(sessionStorage.getItem(storage) ?? "[]");
      set({ b: replay(log), log });
    } catch {
      set({ b: initial(), log: [] });
      warn("Could not restore this demo. Started a new sample session.");
      persist(false);
    }
  }, []);
  const suggestion = useMemo(
    () =>
      session && ids.length === 1 ? recommend(session.b, ids[0]) : undefined,
    [session, ids],
  );
  if (!session) return <div className="social">Opening Demo Mode…</div>;
  const { b, log } = session;
  function save(next: Simulation, actions: Action[]) {
    set({ b: next, log: actions });
    try {
      sessionStorage.setItem(storage, JSON.stringify(actions));
      persist(true);
    } catch {
      persist(false);
    }
  }
  function run(c: Action) {
    try {
      if (log.length >= 500)
        throw Error("Demo session full. Reset to continue.");
      const next = simulate(b, c);
      save(next, [...log, c]);
      warn("");
      return true;
    } catch (e) {
      warn((e as Error).message);
      return false;
    }
  }
  function reset() {
    if (!confirm("Replace this tab’s simulation with the original samples?"))
      return;
    save(initial(), []);
    go("Publish");
    select([1]);
    write("");
    schedule("");
    choose("normal");
    history(false);
    warn("");
  }
  const list = b.posts
    .filter((p) => !p.sample || all)
    .slice()
    .reverse();

  const optimized =
    suggestion && copy.trim() ? rewrite(copy, suggestion.q) : "";
  return (
    <main className="social demo">
      <div className="line">
        <a href="/social">← Social Studio</a>
        <span className="pill">Demo Mode · Simulated activity only</span>
        <button onClick={reset}>Reset demo</button>
      </div>
      <header className="line">
        <div>
          <h1>Social simulator</h1>
          <p>
            No provider calls or real posts.{" "}
            {local
              ? "Saved in this tab until you close it."
              : "Memory only. Reloading may lose changes."}
          </p>
        </div>
        <div className="demo-clock">
          <b>{time(b.now)} MYT</b>
          <div className="line">
            {[
              [hour, "+1 hour"],
              [day, "+1 day"],
              [7 * day, "+7 days"],
            ].map(([ms, label]) => (
              <button
                key={label}
                onClick={() => run({ op: "advance", ms: Number(ms) })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>
      <nav className="tabs line">
        {tabs.map((t) => (
          <button
            key={t}
            aria-pressed={tab === t}
            onClick={() => {
              go(t);
              warn("");
            }}
          >
            {t}
          </button>
        ))}
      </nav>
      {error && (
        <p role="alert" className="notice">
          {error}
        </p>
      )}
      {tab === "Publish" && (
        <div className="grid demo-columns">
          <section className="box">
            <h2>Compose a demo post</h2>
            <div className="demo-options">
              {b.accounts.map((a) => (
                <label key={a.id}>
                  <input
                    type="checkbox"
                    disabled={a.paused}
                    checked={ids.includes(a.id)}
                    onChange={(e) =>
                      select(
                        e.target.checked
                          ? [...ids, a.id]
                          : ids.filter((id) => id !== a.id),
                      )
                    }
                  />
                  {title(a)}
                  {a.paused ? " · Paused" : ""}
                </label>
              ))}
            </div>
            <label>
              Post text
              <textarea
                rows={4}
                maxLength={2000}
                value={copy}
                placeholder="Try a simple tip for growing mint…"
                onChange={(e) => write(e.target.value)}
              />
            </label>
            <details className="comparison">
              <summary>Optimize with local AI</summary>
              {ids.length !== 1 ? (
                <p>Choose one account to personalize the draft.</p>
              ) : !suggestion ? (
                <p>
                  Insufficient evidence. Try three questions and three
                  statements in each time band, then advance a day. The model
                  must beat a simple average.
                </p>
              ) : (
                <>
                  <p>
                    {title(b.accounts[ids[0] - 1])} · {suggestion.n} completed
                    posts
                  </p>
                  <h3>
                    {suggestion.q ? "Question" : "Statement"} ·{" "}
                    {suggestion.pm ? "Evening" : "Morning"}
                  </h3>
                  <p>
                    Estimated {suggestion.rate.toFixed(2)}% first-day engagement
                    on simulated data. Three nearest examples per opening and
                    time band. Average prediction error{" "}
                    {suggestion.error.toFixed(2)} vs{" "}
                    {suggestion.baseline.toFixed(2)} percentage points for a
                    simple average when leaving each post out.
                  </p>
                  <p>
                    {optimized ||
                      "Enter post text to preview a template opening."}
                  </p>
                  <button
                    disabled={!optimized || optimized.length > 2000}
                    onClick={() => {
                      write(optimized);
                      schedule(localTime(suggestion.at));
                    }}
                  >
                    Apply opening and time
                  </button>
                </>
              )}
            </details>
            <label>
              Schedule in MYT · leave blank for now
              <input
                type="datetime-local"
                min={localTime(b.now)}
                value={at}
                onChange={(e) => schedule(e.target.value)}
              />
            </label>
            {at && <button onClick={() => schedule("")}>Clear schedule</button>}
            <label>
              Delivery scenario
              <select
                value={scenario}
                onChange={(e) => choose(e.target.value as Scenario)}
              >
                <option value="normal">Success</option>
                <option value="throttle">
                  Rate limit · automatic retry in 1 hour
                </option>
                <option value="fail">Fail once · retry manually</option>
              </select>
            </label>
            <button
              className="primary"
              disabled={!copy.trim() || !ids.length}
              onClick={() => {
                if (
                  run({
                    op: "post",
                    accounts: ids,
                    copy,
                    at: at ? toTime(at) : b.now,
                    scenario,
                  })
                ) {
                  write("");
                  schedule("");
                  choose("normal");
                }
              }}
            >
              {at ? "Schedule simulation" : "Simulate publishing"} ·{" "}
              {ids.length}
            </button>
          </section>
          <section className="box">
            <h2>Delivery activity</h2>
            <p role="status">
              {list.filter((p) => p.state === "published").length} published ·{" "}
              {
                list.filter(
                  (p) => p.state === "scheduled" || p.state === "retrying",
                ).length
              }{" "}
              pending · {list.filter((p) => p.state === "failed").length} failed
            </p>
            <label>
              <input
                type="checkbox"
                checked={all}
                onChange={(e) => history(e.target.checked)}
              />{" "}
              Show sample history
            </label>
            {!list.length && (
              <div className="demo-intro">
                <h3>Try your first simulation</h3>
                <p>
                  Start with a sample or write your own. Choose a delivery
                  scenario, simulate the post, then advance the clock.
                </p>
                <button
                  disabled={!!copy}
                  onClick={() =>
                    write(
                      "Grow mint on a sunny windowsill. Keep the soil moist and pinch off the tips to encourage new leaves.",
                    )
                  }
                >
                  Use a sample post
                </button>
                <div className="demo-item">
                  <span>Sample history · First 24 hours</span>
                  {platforms.map((n) => {
                    const sample = totals(
                      b.posts.filter(
                        (p) =>
                          p.sample && b.accounts[p.account - 1].network === n,
                      ),
                      b.now,
                      24,
                    );
                    return (
                      <div className="line" key={n}>
                        <b>{networks[n]}</b>
                        <span>
                          {number(sample.views)} views ·{" "}
                          {sample.rate?.toFixed(2)}%
                        </span>
                      </div>
                    );
                  })}
                  <button onClick={() => go("Analytics")}>
                    Compare engagement →
                  </button>
                </div>
              </div>
            )}
            {list.map((p) => {
              const a = b.accounts[p.account - 1],
                m = metrics(p, b.now);
              return (
                <article key={p.id} className="demo-item">
                  <div className="line">
                    <b>{title(a)}</b>
                    <span className="pill">{p.state}</span>
                  </div>
                  <p>{p.copy}</p>
                  <span>
                    {time(p.at)} · Attempts {p.attempts}
                  </span>
                  {p.state === "published" ? (
                    <p>
                      {number(m.views)} views · {m.likes} likes · {m.comments}{" "}
                      comments · +{m.follows} followers
                    </p>
                  ) : (
                    p.state !== "cancelled" && (
                      <>
                        {a.paused && <p>Account paused</p>}
                        {p.state === "retrying" && (
                          <p>Rate limited. Next attempt at the time above.</p>
                        )}
                        <div className="line">
                          {p.state === "failed" && (
                            <button
                              disabled={a.paused}
                              onClick={() => run({ op: "retry", id: p.id })}
                            >
                              Retry now
                            </button>
                          )}
                          <button
                            onClick={() => run({ op: "cancel", id: p.id })}
                          >
                            Cancel delivery
                          </button>
                        </div>
                      </>
                    )
                  )}
                </article>
              );
            })}
          </section>
        </div>
      )}
      {tab === "Analytics" && <Dashboard b={b} />}
      {tab === "Accounts" && (
        <>
          <form
            className="box"
            onSubmit={form((f) => {
              if (
                run({
                  op: "add",
                  network: value(f, "network") as Network,
                  name: value(f, "name"),
                })
              ) {
                select([b.accounts.length + 1]);
                go("Publish");
              }
            })}
          >
            <h2>Add a simulated account</h2>
            <div className="line">
              <select name="network" aria-label="Demo network">
                {platforms.map((n) => (
                  <option key={n} value={n}>
                    {networks[n]}
                  </option>
                ))}
              </select>
              <label>
                Demo account name
                <input required name="name" maxLength={60} />
              </label>
              <button>Add to demo</button>
            </div>
          </form>
          <div className="grid">
            {b.accounts.map((a) => {
              const growth = b.posts
                .filter((p) => p.account === a.id)
                .reduce((n, p) => n + metrics(p, b.now).follows, 0);
              return (
                <div key={a.id} className="box">
                  <h3>{title(a)}</h3>
                  <p>
                    {number(a.base + growth)} followers · +{growth} since start
                    of history
                  </p>
                  <button
                    onClick={() => {
                      if (run({ op: "pause", id: a.id }))
                        select(ids.filter((id) => id !== a.id));
                    }}
                  >
                    {a.paused ? "Resume" : "Pause"}
                  </button>
                </div>
              );
            })}
          </div>
        </>
      )}
      {tab === "Comments" && (
        <div className="box">
          <h2>Sample conversations</h2>
          <p>
            Latest 24 simulated threads, one per post with comments. Advance
            time after publishing.
          </p>
          {b.posts
            .slice()
            .reverse()
            .filter((p) => metrics(p, b.now).comments > 0)
            .slice(0, 24)
            .map((p) => (
              <article className="demo-item" key={p.id}>
                <b>{title(b.accounts[p.account - 1])}</b>
                <span>{p.copy}</span>
                <p>{comment(p)}</p>
                {p.reply ? (
                  <p>Simulated reply · {p.reply}</p>
                ) : (
                  <form
                    className="line"
                    onSubmit={form((f) =>
                      run({ op: "reply", id: p.id, copy: value(f, "reply") }),
                    )}
                  >
                    <input
                      required
                      name="reply"
                      aria-label="Simulated reply"
                      maxLength={500}
                    />
                    <button>Simulate reply</button>
                  </form>
                )}
              </article>
            ))}
        </div>
      )}
      {tab === "Go live checklist" && (
        <section className="box">
          <h2>Prepare a real account</h2>
          <label>
            Network
            <select
              value={network}
              onChange={(e) => platform(e.target.value as Network)}
            >
              {platforms.map((n) => (
                <option key={n} value={n}>
                  {networks[n]}
                </option>
              ))}
            </select>
          </label>
          <p>
            {
              {
                instagram: "Prepare a professional Instagram account.",
                facebook: "Prepare a Facebook Page you manage.",
                x: "Check X app permissions and billing before connecting.",
                tiktok: "TikTok uses manual posting only.",
              }[network]
            }
          </p>
          <p>
            Keep Demo Mode for practice. No accounts, posts or results transfer.
            On a separate owner-protected installation, open Accounts and choose
            Guided setup. Keep delivery disabled during identity verification.
          </p>
          <a href="/social?setup=1" target="_blank" rel="noopener">
            Open Social Studio setup ↗
          </a>
        </section>
      )}
    </main>
  );
}
