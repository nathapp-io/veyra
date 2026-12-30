"use client";
import { useEffect, useMemo, useState, useRef } from "react";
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
import { Glyph, Platform, SampleChart } from "./visuals";
import {
  useBatchDraft,
  Batch,
  Progress,
  CampaignReport,
  names,
} from "./campaigns";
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
function Dashboard({
  b,
  includeSamples,
  initialCampaign,
}: {
  b: Simulation;
  includeSamples: boolean;
  initialCampaign: string;
}) {
  const [windowHours, setWindow] = useState(24);
  const [filter, setFilter] = useState(0);
  const [include, samples] = useState(includeSamples);
  const [name, report] = useState(initialCampaign);
  const posts = b.posts.filter(
    (p) =>
      (name ? p.campaign === name : include || !p.sample) &&
      (!filter || p.account === filter),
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
              disabled={!!name}
              checked={!name && include}
              onChange={(e) => samples(e.target.checked)}
            />{" "}
            Include sample history
          </label>
        </div>
        <CampaignReport
          b={b}
          account={filter}
          hours={windowHours}
          name={name}
          select={report}
        />
        <Progress posts={posts} now={b.now} hours={windowHours} />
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
              <b className="network-name">
                <Platform network={r.network} />
                {networks[r.network]}
              </b>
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
  const draft = useBatchDraft();
  const [campaign, setCampaign] = useState("");
  const [scope, filterCampaign] = useState("");
  const [retryIds, mark] = useState<number[]>([]);
  const [ids, select] = useState([1]);
  const [copy, write] = useState("");
  const [at, schedule] = useState("");
  const [scenario, choose] = useState<Scenario>("normal");
  const [later, setLater] = useState(false);
  const [previous, remember] = useState<{
    copy: string;
    at: string;
    later: boolean;
  }>();
  const [withSamples, setSamples] = useState(true);
  const [filter, limit] = useState("all");
  const [previewId, preview] = useState(0);
  const [error, warn] = useState("");
  const snapshot = useRef<string | null>(null);
  const [local, persist] = useState(true);
  const [all, history] = useState(false);
  const [network, platform] = useState<Network>("instagram");
  useEffect(() => {
    try {
      snapshot.current = localStorage.getItem(storage);
      const log = JSON.parse(
        snapshot.current ?? sessionStorage.getItem(storage) ?? "[]",
      );
      const restored = replay(log);
      if (snapshot.current === null && log.length) {
        localStorage.setItem(storage, JSON.stringify(log));
        snapshot.current = JSON.stringify(log);
      }
      sessionStorage.removeItem(storage);
      set({ b: restored, log });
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
    try {
      if (localStorage.getItem(storage) !== snapshot.current) {
        warn("Demo changed in another tab. Reload to see the latest activity.");
        return false;
      }
      const data = actions.length ? JSON.stringify(actions) : null;
      if (data) localStorage.setItem(storage, data);
      else localStorage.removeItem(storage);
      snapshot.current = data;
      persist(true);
    } catch {
      persist(false);
    }
    set({ b: next, log: actions });
    mark([]);
    return true;
  }
  function run(c: Action) {
    try {
      if (log.length >= 500)
        throw Error("Demo session full. Reset to continue.");
      const next = simulate(b, c);
      if (!save(next, [...log, c])) return false;
      warn("");
      return true;
    } catch (e) {
      warn((e as Error).message);
      return false;
    }
  }
  function reset() {
    if (
      !confirm("Replace this browser’s simulation with the original samples?")
    )
      return;
    if (!save(initial(), [])) return;
    go("Publish");
    setCampaign("");
    draft.clear();
    filterCampaign("");
    mark([]);
    setSamples(true);
    select([1]);
    write("");
    schedule("");
    choose("normal");
    history(false);
    setLater(false);
    remember(undefined);
    limit("all");
    warn("");
  }
  const list = b.posts
    .filter((p) => (scope ? p.campaign === scope : !p.sample || all))
    .slice()
    .reverse();
  const visible = list.filter(
    (p) =>
      filter === "all" ||
      (filter === "pending"
        ? p.state === "scheduled" || p.state === "retrying"
        : p.state === filter),
  );
  const failures = visible.filter(
    (p) => p.state === "failed" && !b.accounts[p.account - 1].paused,
  );
  const selected = failures.filter((p) => retryIds.includes(p.id));
  const active = b.accounts.filter((a) => !a.paused);
  const destination =
    b.accounts[(ids.includes(previewId) ? previewId : ids[0]) - 1];
  const sample =
    "Grow mint on a sunny windowsill. Keep the soil moist and pinch off the tips to encourage new leaves.";
  const move = (id: string) =>
    requestAnimationFrame(() =>
      document.getElementById(id)?.focus({ preventScroll: false }),
    );
  const hasPosts = b.posts.some((p) => !p.sample);
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kuala_Lumpur",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(b.now);
  const optimized =
    suggestion && copy.trim() ? rewrite(copy, suggestion.q) : "";
  return (
    <main className="social demo">
      <div className="demo-top pair">
        <a href="/social">
          <span className="brand-icon" aria-hidden="true" /> <b>Veyra</b>{" "}
          <span className="crumb">/ &nbsp;Social Studio</span>
        </a>
        <span className="mode">Demo Mode</span>
        <button className="plain" onClick={reset}>
          <Glyph name="reset" /> Reset demo
        </button>
      </div>
      <header className="line">
        <div>
          <h1>Social simulator</h1>
          <p>
            Nothing goes live.{" "}
            {local
              ? "Activity is saved in this browser."
              : "Memory only. Reloading may lose changes."}
          </p>
        </div>
        <div className="demo-clock">
          <div className="date" aria-live="polite">
            <Glyph name="clock" />
            <div>
              <small>Demo clock · MYT</small>
              <b>
                {date} · {localTime(b.now).slice(-5)}
              </b>
            </div>
          </div>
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
      <nav className="tabs line" aria-label="Demo workspace">
        {tabs.map((t) => (
          <button
            key={t}
            aria-label={t}
            aria-pressed={tab === t}
            onClick={() => {
              setSamples(true);
              go(t);
              warn("");
            }}
          >
            <Glyph name={t} />
            {t === "Go live checklist" ? (
              <>
                <span className="long-name">{t}</span>
                <span className="short-name">Setup</span>
              </>
            ) : (
              t
            )}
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
          <section className="box composer">
            <div className="pair">
              <h2>New post</h2>
              <button
                className="plain sample-button"
                disabled={!!copy.trim()}
                onClick={() => {
                  write(sample);
                  move("demo-text");
                }}
              >
                <Glyph name="sample" />
                Use a sample post
              </button>
            </div>
            <label>
              Campaign name
              <input
                list="demo-campaigns"
                value={campaign}
                maxLength={80}
                onChange={(e) => setCampaign(e.target.value)}
                placeholder="Optional for a single post"
              />
            </label>
            <datalist id="demo-campaigns">
              {names(b).map((n) => (
                <option key={n}>{n}</option>
              ))}
            </datalist>
            <div className="writing">
              <textarea
                id="demo-text"
                aria-label="Post text"
                rows={3}
                maxLength={2000}
                value={copy}
                placeholder="What would you like to share?"
                onChange={(e) => write(e.target.value)}
              />
              <div className="pair">
                <span>
                  {copy.trim() ? copy.trim().split(/\s+/).length : 0} words
                </span>
                <span>{copy.length} / 2,000</span>
              </div>
            </div>
            <details className="comparison">
              <summary>
                <Glyph name="star" />
                Optimize with local AI
              </summary>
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
                    {time(suggestion.at)} MYT · Estimated{" "}
                    {suggestion.rate.toFixed(2)}% first-day engagement.
                  </p>
                  <details>
                    <summary>How this estimate works</summary>
                    <p>
                      Three nearby examples predict engagement from opening
                      style and time. Leaving out each post in turn, average
                      error was {suggestion.error.toFixed(2)} percentage points
                      versus {suggestion.baseline.toFixed(2)} for a simple
                      average. All examples are simulated.
                    </p>
                  </details>
                  <p>
                    {optimized ||
                      "Enter post text to preview a template opening."}
                  </p>
                  <button
                    disabled={!optimized || optimized.length > 2000}
                    onClick={() => {
                      remember({ copy, at, later });
                      setLater(true);
                      write(optimized);
                      schedule(localTime(suggestion.at));
                    }}
                  >
                    Apply opening and time
                  </button>
                </>
              )}
            </details>
            {previous && (
              <button
                className="plain"
                onClick={() => {
                  write(previous.copy);
                  schedule(previous.at);
                  setLater(previous.later);
                  remember(undefined);
                }}
              >
                Undo AI changes
              </button>
            )}
            <div className="pair">
              <b>
                Destinations <span className="count">{ids.length}</span>
              </b>
              <button
                className="plain"
                disabled={!active.length}
                onClick={() =>
                  select(
                    active.length === ids.length ? [] : active.map((a) => a.id),
                  )
                }
              >
                {ids.length === active.length
                  ? "Clear selection"
                  : "Select all"}
              </button>
            </div>
            <div className="demo-options">
              {b.accounts.map((a) => (
                <label
                  key={a.id}
                  title={title(a)}
                  data-selected={ids.includes(a.id)}
                >
                  <input
                    type="checkbox"
                    aria-label={title(a)}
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
                  <Platform network={a.network} />
                  <span>
                    {a.name}
                    <small className={a.paused ? "" : "channel-name"}>
                      {a.paused ? "Paused" : networks[a.network]}
                    </small>
                  </span>
                  {ids.includes(a.id) && <Glyph name="check" />}
                </label>
              ))}
            </div>
            <Batch
              draft={draft}
              ids={ids}
              b={b}
              campaign={campaign}
              run={run}
              done={() => {
                limit("all");
                history(false);
                filterCampaign(campaign.trim());
                move("demo-activity");
              }}
            />
            <div className="settings">
              <div>
                <b>Publish time</b>
                <div className="segments">
                  <button aria-pressed={!later} onClick={() => setLater(false)}>
                    Now
                  </button>
                  <button
                    aria-pressed={later}
                    onClick={() => {
                      setLater(true);
                      if (!at || toTime(at) <= b.now)
                        schedule(localTime(b.now + hour));
                    }}
                  >
                    Later
                  </button>
                </div>
              </div>
              <label>
                <b>Delivery scenario</b>
                <select
                  value={scenario}
                  onChange={(e) => choose(e.target.value as Scenario)}
                >
                  <option value="normal">Success</option>
                  <option value="throttle">Rate limited</option>
                  <option value="fail">Fail once</option>
                </select>
              </label>
            </div>
            {later && (
              <label>
                Schedule in MYT
                <input
                  type="datetime-local"
                  min={localTime(b.now)}
                  value={at}
                  onChange={(e) => schedule(e.target.value)}
                />
              </label>
            )}
            {scenario !== "normal" && (
              <p>
                {scenario === "fail"
                  ? "The first attempt will fail. Retry from Delivery activity."
                  : "A rate limit triggers an automatic retry one demo hour later."}
              </p>
            )}
            {!ids.length && <p>Choose at least one active destination.</p>}
            <button
              className="primary"
              disabled={!copy.trim() || !ids.length || (later && !at)}
              onClick={() => {
                if (
                  run({
                    op: "post",
                    campaign: campaign.trim() || undefined,
                    accounts: ids,
                    copy,
                    at: later ? toTime(at) : b.now,
                    scenario,
                  })
                ) {
                  write("");
                  filterCampaign(campaign.trim());
                  schedule("");
                  choose("normal");
                  setLater(false);
                  remember(undefined);
                  limit("all");
                  history(false);
                  if (window.matchMedia("(max-width: 850px)").matches)
                    move("demo-activity");
                }
              }}
            >
              <Glyph name={later ? "clock" : "send"} />
              {later ? "Schedule simulation" : "Simulate publishing"} ·{" "}
              {ids.length}
            </button>
          </section>
          <div className="demo-side">
            {copy.trim() && destination && (
              <section className="box preview">
                <div className="pair">
                  <h2>Post preview</h2>
                  {ids.length > 1 && (
                    <select
                      aria-label="Preview destination"
                      value={destination.id}
                      onChange={(e) => preview(Number(e.target.value))}
                    >
                      {ids.map((id) => (
                        <option key={id} value={id}>
                          {title(b.accounts[id - 1])}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="preview-body">
                  <div className="network-name">
                    <Platform network={destination.network} />
                    <div>
                      <b>{destination.name}</b>
                      <small>
                        {networks[destination.network]} ·{" "}
                        {later && at ? at.replace("T", " ") + " MYT" : "Now"}
                      </small>
                    </div>
                  </div>
                  <p>{copy}</p>
                </div>
              </section>
            )}
            <section className="box activity" id="demo-activity" tabIndex={-1}>
              <div className="pair">
                <h2>Delivery activity</h2>
                <label className="history">
                  <input
                    type="checkbox"
                    disabled={!!scope}
                    checked={!scope && all}
                    onChange={(e) => {
                      history(e.target.checked);
                      limit("all");
                    }}
                  />{" "}
                  Show sample history
                </label>
              </div>
              {names(b).length > 0 && (
                <label>
                  Activity campaign
                  <select
                    value={scope}
                    onChange={(e) => {
                      filterCampaign(e.target.value);
                      limit("all");
                      mark([]);
                    }}
                  >
                    <option value="">All campaigns</option>
                    {names(b).map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
              )}
              {list.length > 0 && (
                <div className="filters-demo">
                  {["all", "pending", "published", "failed"].map((state) => (
                    <button
                      key={state}
                      aria-pressed={filter === state}
                      onClick={() => {
                        limit(state);
                        mark([]);
                      }}
                    >
                      {state === "all"
                        ? "All"
                        : state[0].toUpperCase() + state.slice(1)}{" "}
                      <b>
                        {
                          list.filter(
                            (p) =>
                              state === "all" ||
                              (state === "pending"
                                ? ["scheduled", "retrying"].includes(p.state)
                                : p.state === state),
                          ).length
                        }
                      </b>
                    </button>
                  ))}
                </div>
              )}
              {!list.length && (
                <div className="empty-activity">
                  <Glyph name="send" />
                  <h3>Your posts will appear here</h3>
                  <p>
                    {copy.trim()
                      ? "Choose where and when to publish, then start the simulation."
                      : "Write a post or try the sample. Advance the demo clock to see engagement grow."}
                  </p>
                </div>
              )}
              {!!list.length && !visible.length && (
                <p>No matching deliveries.</p>
              )}
              {hasPosts && (
                <div className="pair shortcuts">
                  <button
                    className="plain"
                    onClick={() => run({ op: "advance", ms: day })}
                  >
                    Advance one day
                  </button>
                  <button
                    className="plain"
                    onClick={() => {
                      setSamples(false);
                      go("Analytics");
                      window.scrollTo(0, 0);
                    }}
                  >
                    View analytics →
                  </button>
                </div>
              )}
              {!!failures.length && (
                <div className="line">
                  <button
                    onClick={() =>
                      mark(
                        selected.length
                          ? []
                          : failures
                              .filter(
                                (p, i) =>
                                  failures.findIndex(
                                    (q) => q.account === p.account,
                                  ) === i,
                              )
                              .map((p) => p.id),
                      )
                    }
                  >
                    {selected.length
                      ? "Clear retries"
                      : "Select latest failures"}
                  </button>
                  <button
                    disabled={!selected.length}
                    onClick={() => {
                      if (
                        confirm(
                          "Retry " +
                            selected.length +
                            " simulated deliveries now?\n" +
                            selected
                              .map(
                                (p) =>
                                  title(b.accounts[p.account - 1]) +
                                  " · " +
                                  (p.campaign ?? "Unassigned"),
                              )
                              .join("\n"),
                        )
                      )
                        run({
                          op: "retryMany",
                          ids: selected.map((p) => p.id),
                        });
                    }}
                  >
                    Retry selected · {selected.length}
                  </button>
                  <small>One failure per active account at a time.</small>
                </div>
              )}
              {visible.map((p) => {
                const a = b.accounts[p.account - 1],
                  m = metrics(p, b.now);
                return (
                  <article key={p.id} className="demo-item">
                    <div className="line">
                      <b className="network-name">
                        <Platform network={a.network} />
                        {title(a)}
                      </b>
                      <span data-state={p.state} className="pill">
                        {p.state}
                      </span>
                    </div>
                    {p.campaign && <small>{p.campaign}</small>}
                    {p.state === "failed" && !a.paused && (
                      <label>
                        <input
                          type="checkbox"
                          checked={retryIds.includes(p.id)}
                          onChange={(e) =>
                            mark([
                              ...selected
                                .filter((q) => q.account !== p.account)
                                .map((q) => q.id),
                              ...(e.target.checked ? [p.id] : []),
                            ])
                          }
                        />{" "}
                        Retry {title(a)} · #{p.id}
                      </label>
                    )}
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
            {!hasPosts && !all && (
              <SampleChart
                board={b}
                open={() => {
                  setSamples(true);
                  go("Analytics");
                  window.scrollTo(0, 0);
                }}
              />
            )}
          </div>
        </div>
      )}
      {tab === "Analytics" && (
        <Dashboard
          b={b}
          initialCampaign={withSamples ? "" : scope}
          includeSamples={withSamples}
        />
      )}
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
                  <h3 className="network-name">
                    <Platform network={a.network} />
                    {title(a)}
                  </h3>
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
                <b className="network-name">
                  <Platform network={b.accounts[p.account - 1].network} />
                  {title(b.accounts[p.account - 1])}
                </b>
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
