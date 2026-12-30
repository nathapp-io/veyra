"use client";
import { useEffect, useState } from "react";
import type {
  Account,
  Delivery,
  SocialAsset,
  SocialView,
} from "@veyra/contracts";
import { form, label, local, request, value, type Save } from "./shared";
import { Health } from "./health";
import { Accounts } from "./accounts";
import { Composer } from "./composer";
import { Inbox } from "./inbox";
import { Queue } from "./queue";
import { Experiments } from "./experiments";
import { Ideas } from "./ideas";
import { Planner } from "./planner";
import { Weekly } from "./weekly";
import { Reports } from "./reports";
import { useDeliveryDrafts } from "./delivery-editor";
import { Calendar, Campaigns, Overview } from "./workspace";
import { Library } from "./library";
import "./social.css";
import "./workspace.css";

const tabs = [
  "Overview",
  "Posts",
  "Calendar",
  "Campaigns",
  "Media",
  "Accounts",
  "Analytics",
  "Weekly brief",
  "Weekly plan",
  "Ideas",
  "Experiments",
  "Inbox",
] as const;
type Tab = (typeof tabs)[number] | "Compose";
export default function Social() {
  const [videoCampaign, seedCampaign] = useState("");
  const [videoMode, video] = useState(false),
    [production, focusTopic] = useState("");
  const drafts = useDeliveryDrafts();
  const [media, attach] = useState<SocialAsset>();
  const [campaign, scope] = useState("");
  const [board, set] = useState<SocialView>(),
    [tab, go] = useState<Tab>("Posts"),
    [brand, filter] = useState(""),
    [account, choose] = useState(""),
    [status, limit] = useState("");
  const [error, warn] = useState(""),
    [busy, wait] = useState(false),
    [key, unlock] = useState(""),
    [topic, pick] = useState(""),
    [copy, duplicate] = useState<Delivery>();
  const [prompt, ask] = useState(""),
    [answer, show] = useState(""),
    [now, tick] = useState(0);
  async function run(fn: () => Promise<void>) {
    wait(true);
    warn("");
    try {
      await fn();
    } catch (e) {
      warn(e instanceof Error ? e.message : "Try again.");
    } finally {
      wait(false);
    }
  }
  function refresh(secret: string) {
    void run(async () => {
      const b = await request<SocialView>("social", secret);
      set(b);
      unlock(secret);
      if (!b.brands.length) go("Accounts");
      else if (
        !board &&
        new URLSearchParams(location.search).get("production")
      ) {
        focusTopic(new URLSearchParams(location.search).get("production")!);
        go("Posts");
      } else if (!board && b.durable)
        go((t) => (t === "Posts" ? "Overview" : t));
    });
  }
  useEffect(() => {
    const t = new URLSearchParams(location.search).get("topic");
    if (t) {
      pick(t);
      go("Compose");
    }
    if (!t && new URLSearchParams(location.search).get("setup") === "1")
      go("Accounts");
    refresh("");
    tick(Date.now());
    const i = setInterval(() => tick(Date.now()), 30000);
    return () => clearInterval(i);
  }, []);
  if (!board)
    return (
      <div className="social studio-login">
        <a href="/">← Veyra</a>
        <h1>Social studio</h1>
        <p>Plan posts, manage accounts and review results in one workspace.</p>
        <a href="/social/demo" target="_blank" rel="noopener">
          Try Demo Mode ↗
        </a>
        {error ? (
          <form
            className="box"
            onSubmit={form((f) => refresh(value(f, "key")))}
          >
            <p role="alert">
              {error} Persistent storage requires a configured social owner key.
            </p>
            <input
              name="key"
              type="password"
              placeholder="Owner key"
              aria-label="Owner key"
            />
            <button>Retry</button>
          </form>
        ) : (
          <p>Opening planner…</p>
        )}
      </div>
    );
  const b = board;
  const save: Save = (change, after) =>
    void run(async () => {
      const next = await request<SocialView>("social", key, {
        version: b.version,
        change,
      });
      set(next);
      after?.();
    });
  const sync = (a: Account, id?: string, reply?: string) =>
    void run(async () => {
      if (
        !confirm(
          id
            ? "Send this public reply from " + label(a) + "?\n" + reply
            : "Import recent posts and comments from " + label(a) + "?",
        )
      )
        return;
      const result = await request<{ message: string }>("social/sync", key, {
        op: id ? "send" : "sync",
        account: a.id,
        version: b.version,
        confirmed: true,
        id,
        reply,
      });
      set(await request<SocialView>("social", key));
      warn(result.message);
    });
  const accounts = b.accounts.filter((a) => !brand || a.brand === brand);
  const visible = accounts.filter((a) => !account || a.id === account);
  const posts = b.posts.filter((p) => visible.some((a) => a.id === p.account));
  const due = (p: Delivery) =>
    !p.dispatch &&
    p.state === "scheduled" &&
    !b.stale.includes(p.id) &&
    Date.parse(p.at) <= now;
  const filtered = posts.filter(
    (p) =>
      (!production || p.production?.topic === production) &&
      (!campaign || p.campaign === campaign) &&
      (!status ||
        (status === "failed" && p.retryable) ||
        p.state === status ||
        (status === "due" && due(p))),
  );
  const accountOf = (p: Delivery) =>
    b.accounts.find((a) => a.id === p.account)!;
  function changeBrand(s: string) {
    scope("");
    filter(s);
    choose("");
    limit("");
  }
  function compose(p?: Delivery, asset?: SocialAsset, ai = false) {
    video(ai || !!p?.production);
    seedCampaign(campaign);
    focusTopic("");
    attach(asset ?? p?.attachment);
    duplicate(p);
    pick("");
    changeBrand(p ? accountOf(p).brand : brand);
    go("Compose");
  }
  return (
    <div className="social studio-work">
      <div className="line studio-top">
        <a href="/" className="wordmark">
          Veyra
        </a>
        <a href="/social/demo" target="_blank" rel="noopener">
          Try Demo Mode ↗
        </a>
        <span className="pill">
          {b.durable ? "PostgreSQL" : "Temporary demo · resets on restart"} ·{" "}
          {b.live ? "Live controls enabled" : "Manual delivery"}
        </span>
        <button onClick={() => refresh(key)} disabled={busy}>
          Refresh
        </button>
      </div>
      <div className="line title">
        <h1>Social studio</h1>
        <button
          disabled={!b.accounts.length || tab === "Compose"}
          onClick={() => compose(undefined, undefined, true)}
        >
          Create AI video
        </button>
        <button
          className="primary"
          onClick={() => compose()}
          disabled={!b.accounts.length || tab === "Compose"}
        >
          ＋ New post
        </button>
      </div>
      <Health board={board} secret={key} />
      <div
        className="line tabs"
        role="navigation"
        aria-label="Social workspace"
      >
        {tabs.map((t) => (
          <button
            key={t}
            aria-pressed={t === tab}
            onClick={() => {
              go(t);
              focusTopic("");
              scope("");
              warn("");
              limit("");
            }}
          >
            {t}
            {t === "Inbox"
              ? " · " + b.inbox.filter((m) => !m.closed).length
              : ""}
          </button>
        ))}
      </div>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      <fieldset disabled={busy}>
        {tab !== "Compose" && tab !== "Media" && (
          <div className="line filters">
            <select
              aria-label="Brand filter"
              value={brand}
              onChange={(e) => changeBrand(e.target.value)}
            >
              <option value="">All brands</option>
              {b.brands.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
            {tab !== "Accounts" && (
              <select
                aria-label="Account filter"
                value={account}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">All accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {label(a)}
                  </option>
                ))}
              </select>
            )}
            {(tab === "Posts" || tab === "Calendar") && (
              <select
                aria-label="Status filter"
                value={status}
                onChange={(e) => limit(e.target.value)}
              >
                <option value="">All states</option>
                <option value="failed">Failed · retry available</option>
                {[
                  "draft",
                  "scheduled",
                  "due",
                  "paused",
                  "recorded",
                  "cancelled",
                ].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            )}
            {!!campaign && (
              <button onClick={() => scope("")}>Campaign · {campaign} ×</button>
            )}
            {production && (
              <button onClick={() => focusTopic("")}>
                Linked video drafts ×
              </button>
            )}
            <span>MYT · UTC+8</span>
          </div>
        )}
        {tab === "Overview" && (
          <Overview
            b={b}
            posts={posts}
            accounts={visible}
            now={now}
            open={(t, state) => {
              go(t);
              limit(state ?? "");
              scope("");
            }}
          />
        )}
        {tab === "Calendar" && (
          <Calendar
            b={b}
            posts={filtered}
            now={now}
            save={save}
            dirty={(id) => !!drafts.get(id).baseline}
          />
        )}
        {tab === "Campaigns" && (
          <Campaigns
            createVideo={(s, n) => {
              compose(undefined, undefined, true);
              changeBrand(s);
              seedCampaign(n);
            }}
            now={now}
            b={b}
            key={JSON.stringify([brand, account])}
            accounts={visible}
            posts={posts}
            save={save}
            open={(s, n) => {
              changeBrand(s);
              scope(n);
              go("Posts");
            }}
          />
        )}
        {tab === "Media" && (
          <Library
            board={b}
            open={(id) => {
              changeBrand("");
              focusTopic(id);
              go("Posts");
            }}
            secret={key}
            onPick={(s) => compose(undefined, s)}
          />
        )}
        {tab === "Accounts" && (
          <Accounts
            {...{ b, brand, accounts, save, sync, changeBrand }}
            secret={key}
          />
        )}
        {tab === "Compose" && (
          <Composer
            videoMode={videoMode}
            videoCampaign={videoCampaign}
            b={b}
            initial={brand}
            media={media}
            secret={key}
            topic={topic}
            copy={copy}
            ask={ask}
            save={(cmd) =>
              save(cmd, () => {
                if (cmd.op === "group") return;
                go("Posts");
                changeBrand("");
              })
            }
          />
        )}
        {(tab === "Posts" || tab === "Calendar") && (
          <>
            <div className="grid stats">
              {[
                ["Drafts", "draft"],
                ["Scheduled", "scheduled"],
                ["Due now", "due"],
                ["Recorded", "recorded"],
              ].map(([name, s]) => (
                <button key={s} onClick={() => limit(s)}>
                  {name}
                  <strong>
                    {
                      posts
                        .filter(
                          (p) =>
                            !production || p.production?.topic === production,
                        )
                        .filter((p) => !campaign || p.campaign === campaign)
                        .filter((p) => (s === "due" ? due(p) : p.state === s))
                        .length
                    }
                  </strong>
                </button>
              ))}
            </div>
            {!filtered.length && (
              <div className="box">
                <h2>No matching posts</h2>
                <p>
                  Choose another filter or start a post. Scheduled times are
                  reminders only.
                </p>
              </div>
            )}
            <Queue
              live={(p, a, media) =>
                void run(async () => {
                  const g = await request<{
                    nativeId?: string;
                    connected?: boolean;
                  }>("social/grants", key, { account: a.id, op: "status" });
                  if (!g.connected) throw Error("Reconnect the account first.");
                  if (
                    !confirm(
                      "Publish publicly to " +
                        label(a) +
                        " (ID " +
                        g.nativeId +
                        ") at " +
                        local(p.at) +
                        " MYT?" +
                        (a.network === "x" ? " X usage is billed." : "") +
                        "\n" +
                        p.text +
                        "\n" +
                        (media ?? ""),
                    )
                  )
                    return;
                  await request("social/dispatch", key, {
                    version: b.version,
                    id: p.id,
                    identity: g.nativeId,
                    confirmed: true,
                    media,
                  });
                  set(await request<SocialView>("social", key));
                })
              }
              key={JSON.stringify([brand, account, tab, status, campaign])}
              secret={key}
              drafts={drafts}
              {...{ filtered, save, compose, accountOf, due, b }}
              calendar={tab === "Calendar"}
            />
          </>
        )}
        {now > 0 && (
          <div hidden={tab !== "Weekly plan"}>
            <button
              onClick={() =>
                ask(
                  "Suggest a seven-day content plan in MYT for " +
                    visible.length +
                    " accounts with " +
                    posts.filter((p) => p.state === "scheduled").length +
                    " scheduled posts overall. Give a theme, caption idea and suggested time each day. Avoid invented claims. I will check conflicts locally.",
                )
              }
            >
              Suggest a weekly plan
            </button>
            <Planner
              key={JSON.stringify([brand, account, b.version, b.stale])}
              board={b}
              brand={brand}
              account={account}
              now={now}
            />
          </div>
        )}
        {tab === "Experiments" && (
          <Experiments board={b} accounts={visible} now={now} save={save} />
        )}
        {tab === "Ideas" && (
          <Ideas
            now={now}
            accounts={visible}
            board={b}
            save={save}
            secret={key}
            run={run}
          />
        )}
        {tab === "Weekly brief" && (
          <Weekly accounts={visible} posts={posts} ask={ask} now={now} />
        )}
        {tab === "Analytics" && (
          <Reports
            now={now}
            experiments={b.experiments}
            accounts={visible}
            posts={posts.filter((p) => p.state === "recorded")}
            save={save}
            ask={ask}
          />
        )}
        {tab === "Inbox" && (
          <Inbox {...{ b, visible, save, sync, ask }} canSend={!!key} />
        )}
      </fieldset>
      {prompt && (
        <div className="shade">
          <div className="box dialog" role="dialog" aria-label="AI preview">
            <h2>Review AI request</h2>
            <p>
              {b.model
                ? b.model.provider + " · " + b.model.modelId
                : "No model configured. You can still edit manually."}{" "}
              Remove personal information before sending.
            </p>
            <textarea
              aria-label="AI request"
              value={prompt}
              onChange={(e) => {
                ask(e.target.value);
                show("");
              }}
              disabled={busy}
            />
            <div className="line">
              <button
                disabled={busy || !b.model}
                onClick={() =>
                  void run(async () =>
                    show(
                      (
                        await request<{ text: string }>("social/suggest", key, {
                          prompt,
                          model: b.model,
                          confirmed: true,
                        })
                      ).text,
                    ),
                  )
                }
              >
                Send to model
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  ask("");
                  show("");
                }}
              >
                Close
              </button>
            </div>
            {error && <p role="alert">{error}</p>}
            {answer && (
              <>
                <p>{answer}</p>
                <button
                  onClick={() =>
                    void run(() => navigator.clipboard.writeText(answer))
                  }
                >
                  Copy suggestion
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
