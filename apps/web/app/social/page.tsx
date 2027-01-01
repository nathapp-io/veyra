"use client";
import { useEffect, useRef, useState } from "react";
import type {
  Account,
  Delivery,
  SocialAsset,
  SocialView,
} from "@veyra/contracts";
import {
  form,
  label,
  local,
  request,
  value,
  type Save,
  type Use,
} from "./shared";
import { Health } from "./health";
import { Accounts } from "./accounts";
import { AutoReminders } from "./auto-reminders";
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
import { withHashtags } from "./suggestion";
import { SocialNav, isSection, type Section } from "./navigation";
import "./social.css";
import "./workspace.css";

type Tab = Section | "Compose";
function PreviewDialog({
  busy,
  close,
  children,
}: {
  busy: boolean;
  close: () => void;
  children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector("textarea")?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="box dialog"
      aria-label="AI preview"
      aria-describedby="request-info"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) {
          dialog.current?.close();
          close();
        }
      }}
    >
      {children}
    </dialog>
  );
}
export default function Social() {
  const [videoCampaign, seedCampaign] = useState("");
  const [videoMode, video] = useState(false),
    [production, focusTopic] = useState("");

  const [media, attach] = useState<SocialAsset>();
  const [campaign, scope] = useState("");
  const [board, set] = useState<SocialView>(),
    [tab, setTab] = useState<Tab>("Posts"),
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
  const [draftId, keepDraft] = useState("");
  const drafts = useDeliveryDrafts(board?.posts);
  const [draftAccounts, setDraftAccounts] = useState<string[]>([]);
  const [draftBrand, setDraftBrand] = useState("");
  const [backgroundResult, notify] = useState("");
  const previousEntry = useRef<{ url: string; state: unknown } | null>(null);
  const [dirty, mark] = useState(false);
  const [receipt, announce] = useState("");
  const message = useRef<HTMLParagraphElement>(null);
  const statusFilter = useRef<HTMLSelectElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const [promptOpen, openPrompt] = useState(false);
  const [use, offer] = useState<Use>();
  // The review is modal, so the caption cannot change while it is open.
  const improved = use && answer ? use.merge(use.caption, answer) : null;
  function preview(text: string, target?: Use) {
    offer(target);
    warn("");
    ask(text);
    show("");
    openPrompt(true);
  }
  function closePreview() {
    openPrompt(false);
    offer(undefined);
    ask("");
    show("");
    warn("");
  }
  function go(next: Tab) {
    if (busy && next === "Compose") return;
    warn("");
    notify("");
    window.scrollTo(0, 0);
    announce("");
    setTab(next);
    const url = new URL(location.href);
    url.search = "";
    url.searchParams.set("section", next);
    if (url.href !== location.href) history.pushState(null, "", url);
  }
  useEffect(() => {
    function protect(e: BeforeUnloadEvent) {
      if (!dirty && !drafts.dirty) return;
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty, drafts.dirty]);
  useEffect(() => {
    if (receipt || error) {
      message.current?.focus();
      message.current?.scrollIntoView({ block: "start" });
    }
  }, [receipt, error]);
  // Saving disables the page, which drops keyboard focus. Give it back unless
  // a message, a dialog or the creator has moved it since.
  useEffect(() => {
    if (busy) {
      // A press elsewhere, even on plain text, means the creator moved on.
      const moved = () => {
        returnTo.current = null;
      };
      window.addEventListener("pointerdown", moved, true);
      return () => window.removeEventListener("pointerdown", moved, true);
    }
    const field = returnTo.current;
    returnTo.current = null;
    if (field?.isConnected && document.activeElement === document.body)
      field.focus({ preventScroll: true });
  }, [busy]);
  useEffect(() => {
    if (!board) return;
    const url = new URL(location.href);
    if (!url.searchParams.has("topic") && !url.searchParams.has("setup")) {
      url.searchParams.set("section", tab);
      for (const [k, v] of Object.entries({ account, status, production })) {
        if (v) url.searchParams.set(k, v);
        else url.searchParams.delete(k);
      }
    }
    history.replaceState(
      {
        ...history.state,
        brand,
        campaign,
        draftId: tab === "Compose" ? draftId : undefined,
      },
      "",
      url,
    );
    previousEntry.current = { url: location.href, state: history.state };
  }, [board, tab, brand, account, status, production, campaign, draftId]);
  useEffect(() => {
    if (!board) return;
    const back = () => {
      const room = document.querySelector<HTMLDialogElement>(
        "dialog.production-room[open]",
      );
      if (room) {
        // Use the Escape handler so motion and script edits share one guard.
        room.dispatchEvent(new Event("cancel", { cancelable: true }));
        if (room.open && previousEntry.current) {
          history.pushState(
            previousEntry.current.state,
            "",
            previousEntry.current.url,
          );
          return;
        }
      }
      notify("");
      const params = new URLSearchParams(location.search);
      const next =
        params.get("section") ??
        (params.has("topic")
          ? "Compose"
          : params.has("setup")
            ? "Accounts"
            : "Posts");
      filter(history.state?.brand ?? "");
      scope(history.state?.campaign ?? "");
      choose(params.get("account") ?? "");
      limit(params.get("status") ?? "");
      focusTopic(params.get("production") ?? "");
      announce("");
      warn("");
      if (
        next === "Compose" &&
        (!draftId || history.state?.draftId !== draftId)
      ) {
        history.replaceState(null, "", "?section=Posts");
        warn(
          "That draft is no longer available." +
            (dirty ? " Use Resume to open your current draft." : ""),
        );
        setTab("Posts");
        return;
      }
      setTab(next === "Compose" || isSection(next) ? next : "Posts");
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [board, draftId, dirty]);
  async function run(fn: () => Promise<void>) {
    const focused = document.activeElement;
    returnTo.current =
      focused instanceof HTMLElement && focused !== document.body
        ? focused
        : null;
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
      announce("");
      notify("");
      unlock(secret);
      const params = new URLSearchParams(location.search);
      const section = params.get("section");
      if (!board) {
        const selected = b.accounts.find((a) => a.id === params.get("account"));
        choose(selected?.id ?? "");
        const previous = history.state?.brand;
        filter(
          selected?.brand ?? (b.brands.includes(previous) ? previous : ""),
        );
        scope(history.state?.campaign ?? "");
        limit(params.get("status") ?? "");
        focusTopic(params.get("production") ?? "");
      }
      if (!b.brands.length) setTab("Accounts");
      else if (!board && isSection(section)) setTab(section);
      else if (
        !board &&
        new URLSearchParams(location.search).get("production")
      ) {
        focusTopic(new URLSearchParams(location.search).get("production")!);
        setTab("Posts");
      } else if (!board && b.durable)
        setTab((t) => (t === "Posts" ? "Overview" : t));
    });
  }
  useEffect(() => {
    const t = new URLSearchParams(location.search).get("topic");
    if (t) {
      pick(t);
      keepDraft(crypto.randomUUID());
      setTab("Compose");
    }
    if (!t && new URLSearchParams(location.search).get("setup") === "1")
      setTab("Accounts");
    refresh("");
    tick(Date.now());
    const i = setInterval(() => tick(Date.now()), 30000);
    return () => clearInterval(i);
  }, []);
  if (!board)
    return (
      <div className="social studio-login">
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
      announce("");
      notify("");
      if (change.op === "schedule")
        notify(
          change.ids.length +
            (change.ids.length === 1 ? " reminder" : " reminders") +
            " scheduled · Nothing published",
        );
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
        (status === "unread" && !!p.auto && !p.auto.read) ||
        p.state === status ||
        (status === "due" && due(p))),
  );
  // A zero count is hidden unless its filter is on, so it can be turned off.
  const counts = (
    [
      ["Drafts", "draft"],
      ["Scheduled", "scheduled"],
      ["Due now", "due"],
      ["Recorded", "recorded"],
    ] as const
  )
    .map(
      ([name, s]) =>
        [
          name,
          s,
          posts.filter(
            (p) =>
              (!production || p.production?.topic === production) &&
              (!campaign || p.campaign === campaign) &&
              (s === "due" ? due(p) : p.state === s),
          ).length,
        ] as const,
    )
    .filter(([, s, count]) => count > 0 || status === s);
  const accountOf = (p: Delivery) =>
    b.accounts.find((a) => a.id === p.account)!;
  function changeBrand(s: string) {
    scope("");
    filter(s);
    choose("");
    limit("");
  }
  function compose(
    p?: Delivery,
    asset?: SocialAsset,
    ai = false,
    newCampaign = false,
    requestedBrand = brand,
  ) {
    if (busy) return false;
    const destination =
      !newCampaign && !p ? accounts.find((a) => a.id === account) : undefined;
    const targetBrand = p
      ? accountOf(p).brand
      : destination?.brand || requestedBrand || b.brands[0];
    const sameAccount =
      !destination ||
      (draftAccounts.length === 1 && draftAccounts[0] === destination.id);
    if (
      dirty &&
      draftBrand === targetBrand &&
      sameAccount &&
      !p &&
      !asset &&
      ai === videoMode &&
      !newCampaign
    ) {
      go("Compose");
      return true;
    }
    if (
      dirty &&
      !confirm(
        "Discard the unfinished draft for " +
          draftBrand +
          " and start another for " +
          targetBrand +
          (destination ? " / " + destination.name : "") +
          "? Cancel to keep the draft.",
      )
    )
      return false;
    keepDraft(crypto.randomUUID());
    setDraftBrand(targetBrand);
    mark(!!asset || !!p);
    video(ai || !!p?.production);
    seedCampaign(campaign);
    focusTopic("");
    attach(asset ?? p?.attachment);
    duplicate(p);
    pick("");
    changeBrand(
      destination?.brand ?? (p ? accountOf(p).brand : requestedBrand),
    );
    go("Compose");
    return true;
  }
  function visit(next: Section) {
    go(next);
    focusTopic("");
    scope("");
    limit("");
  }
  return (
    <div
      className={"social studio-work" + (tab === "Compose" ? " composing" : "")}
    >
      <div className="line studio-top">
        <h1 hidden={tab === "Compose"}>Social studio</h1>
        {!b.durable && (
          <details className="demo-note">
            <summary>Demo</summary>
            <p>
              Posts and accounts are kept in memory and cleared when the API
              restarts.{!b.live && " Nothing is posted for you."}
            </p>
          </details>
        )}
        {b.live && <span className="pill">Live controls enabled</span>}
        <button onClick={() => refresh(key)} disabled={busy}>
          Refresh
        </button>
        <div className="studio-actions" hidden={tab === "Compose"}>
          <button
            disabled={!b.accounts.length || busy}
            onClick={() => compose(undefined, undefined, true)}
          >
            Create AI video
          </button>
          <button
            className="primary"
            onClick={() => compose()}
            disabled={!b.accounts.length || busy}
          >
            ＋ New post
          </button>
        </div>
      </div>
      {dirty && tab !== "Compose" && (
        <button disabled={busy} onClick={() => go("Compose")}>
          Resume unfinished {videoMode ? "video" : "post"} · {draftBrand}
        </button>
      )}
      <Health board={board} secret={key} />
      <SocialNav
        tab={tab}
        open={visit}
        conversations={b.inbox.filter((m) => !m.closed).length}
      />
      {backgroundResult && (
        <p role="status" className="save-result">
          {backgroundResult}
        </p>
      )}
      {receipt && !error && tab === "Posts" && (
        <p role="status" ref={message} tabIndex={-1} className="save-result">
          {receipt}
        </p>
      )}
      {error && !promptOpen && (
        <p className="notice" role="alert" ref={message} tabIndex={-1}>
          {error}
        </p>
      )}
      <fieldset disabled={busy}>
        {tab !== "Compose" &&
          tab !== "Media" &&
          tab !== "Automatic reminders" && (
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
                  ref={statusFilter}
                  value={status}
                  onChange={(e) => limit(e.target.value)}
                >
                  <option value="">All states</option>
                  <option value="failed">Failed · retry available</option>
                  <option value="unread">Not read yet</option>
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
                <button onClick={() => scope("")}>
                  Campaign · {campaign} ×
                </button>
              )}
              {production && (
                <button onClick={() => focusTopic("")}>
                  Linked video drafts ×
                </button>
              )}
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
            dirty={drafts.pending}
          />
        )}
        {tab === "Campaigns" && (
          <Campaigns
            createVideo={(s, n) => {
              if (!compose(undefined, undefined, true, true, s)) return;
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
        {tab === "Automatic reminders" && (
          <AutoReminders
            b={b}
            secret={key}
            save={save}
            write={(id, name) => {
              // The profile and the Social brand may differ in case.
              const own = b.brands.find(
                (n) => n.toLowerCase() === name.toLowerCase(),
              );
              if (!compose(undefined, undefined, false, true, own)) return;
              pick(id);
            }}
          />
        )}
        {(tab === "Compose" || (dirty && !!draftId)) && (
          <div
            key={draftId}
            hidden={tab !== "Compose"}
            onChangeCapture={() => mark(true)}
            onClickCapture={(e) => {
              if ((e.target as Element).closest("button[type=button]"))
                mark(true);
            }}
          >
            {dirty && (
              <button
                onClick={() => {
                  if (confirm("Discard the unfinished draft?")) {
                    keepDraft("");
                    mark(false);
                    go("Posts");
                  }
                }}
              >
                Discard draft
              </button>
            )}
            <Composer
              videoMode={videoMode}
              videoCampaign={videoCampaign}
              b={b}
              initial={brand}
              onBrand={setDraftBrand}
              onAccounts={setDraftAccounts}
              media={media}
              secret={key}
              topic={topic}
              copy={copy}
              ask={preview}
              save={(cmd) => {
                save(cmd, () => {
                  if (cmd.op !== "plan") return;
                  keepDraft("");
                  mark(false);
                  const count = cmd.variants.length;
                  const result = cmd.schedule
                    ? count +
                      (count === 1 ? " reminder" : " reminders") +
                      " scheduled · Nothing published"
                    : count +
                      (count === 1 ? " draft" : " drafts") +
                      " saved · No reminders scheduled";
                  if (history.state?.draftId !== draftId) {
                    notify(result);
                    return;
                  }
                  go("Posts");
                  focusTopic("");
                  changeBrand("");
                  announce(result);
                });
              }}
            />
          </div>
        )}
        {(tab === "Posts" || tab === "Calendar") && (
          <>
            {counts.length > 0 && (
              <div
                className="count-chips"
                role="group"
                aria-label="Post counts"
              >
                {counts.map(([name, s, count]) => (
                  <button
                    key={s}
                    aria-pressed={status === s}
                    onClick={() => {
                      limit(status === s ? "" : s);
                      // Clearing a zero count removes its chip.
                      if (status === s && !count) statusFilter.current?.focus();
                    }}
                  >
                    {name + " · " + count}
                  </button>
                ))}
              </div>
            )}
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
              live={(p, a, media, notes) =>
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
                        (media ?? "") +
                        (notes.length
                          ? "\n\nLook at this first:\n" + notes.join("\n")
                          : ""),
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
                preview(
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
          <Weekly accounts={visible} posts={posts} ask={preview} now={now} />
        )}
        {tab === "Analytics" && (
          <Reports
            now={now}
            experiments={b.experiments}
            filtered={!!(brand || account)}
            openPosts={() => {
              go("Posts");
              limit("");
            }}
            accounts={visible}
            posts={posts.filter((p) => p.state === "recorded")}
            save={save}
            ask={preview}
          />
        )}
        {tab === "Inbox" && (
          <Inbox
            {...{ b, visible, save, sync, ask: preview }}
            canSend={!!key}
          />
        )}
      </fieldset>
      {promptOpen && (
        <PreviewDialog busy={busy} close={closePreview}>
          <h2>Review AI request</h2>
          <p id="request-info">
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
              disabled={busy || !b.model || !prompt.trim()}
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
              onClick={(e) => {
                e.currentTarget.closest("dialog")?.close();
                closePreview();
              }}
            >
              Close
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
          {answer && (
            <>
              <p>{answer}</p>
              {improved !== null && (
                <>
                  <h3>Caption after this change</h3>
                  <p className="improved">{improved}</p>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={(e) => {
                      e.currentTarget.closest("dialog")?.close();
                      closePreview();
                      use!.apply(improved);
                    }}
                  >
                    Use this
                  </button>
                </>
              )}
              {use && improved === null && (
                <p>
                  {use.merge === withHashtags
                    ? "This answer has no new hashtags."
                    : "This answer has no caption to use."}
                </p>
              )}
              <button
                onClick={() =>
                  void run(() => navigator.clipboard.writeText(answer))
                }
              >
                Copy suggestion
              </button>
            </>
          )}
        </PreviewDialog>
      )}
      <footer className="time-note">
        All times are Malaysia time (MYT, UTC+8).{" "}
        <a href="/social/demo" target="_blank" rel="noopener">
          Try Demo Mode ↗
        </a>
      </footer>
    </div>
  );
}
