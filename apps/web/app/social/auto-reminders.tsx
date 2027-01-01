import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Account,
  BrandReminders,
  RemindersChange,
  RemindersView,
  SocialView,
} from "@veyra/contracts";
import { endLabel } from "../brands/automatic-work";
import { label, networks, request, type Save } from "./shared";

const hours = Array.from({ length: 14 }, (_, i) => i + 8);
const clock = (hour: number) =>
  (hour % 12 || 12) + ":00 " + (hour < 12 ? "am" : "pm");
const many = (n: number, one: string) => n + " " + one + (n === 1 ? "" : "s");
const takesText = (a: Account) => a.network === "x" || a.network === "facebook";

/** What Veyra does with an approved Post, one agreement for each brand. */
export function AutoReminders({
  b,
  secret,
  save,
  write,
}: {
  b: SocialView;
  secret: string;
  save: Save;
  write: (topic: string, brand: string) => void;
}) {
  const [view, setView] = useState<RemindersView | "failed" | null>(null);
  const [editing, edit] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const load = useCallback(async () => {
    setView(null);
    setView(
      await request<RemindersView>("social/reminders", secret).catch(
        () => "failed" as const,
      ),
    );
  }, [secret]);
  useEffect(() => void load(), [load]);

  async function change(body: RemindersChange, done: string) {
    if (sending) return;
    setSending(true);
    setError("");
    setNote("");
    try {
      setView(await request<RemindersView>("social/reminders", secret, body));
      edit(null);
      setNote(done);
      heading.current?.focus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Try again.");
    } finally {
      setSending(false);
    }
  }
  const unread = b.posts.filter(
    (p) => p.auto && !p.auto.read && p.state === "scheduled" && !p.dispatch,
  );
  const ready = view !== null && view !== "failed" ? view : null;
  return (
    <section className="auto-reminders" aria-labelledby="auto-reminders-title">
      <h3 id="auto-reminders-title" ref={heading} tabIndex={-1}>
        After you approve a Post
      </h3>
      <p>
        Veyra can write a version for each account, choose a free day and set a
        reminder. A version with anything to look at stays a draft. Nothing is
        published without your approval of that post.
      </p>
      {note && <p role="status">{note}</p>}
      {error && !editing && <p role="alert">{error}</p>}
      {view === null && <p>Reading your choices…</p>}
      {view === "failed" && (
        <div role="alert">
          <p>Your choices could not be read.</p>
          <button onClick={() => void load()}>Retry</button>
        </div>
      )}
      {!b.durable && <p>This needs a database and the social owner key.</p>}
      {ready && b.durable && !ready.brands.length && (
        <p>Create a brand and an account under Accounts first.</p>
      )}
      {ready?.brands.map((row) =>
        editing === row.brand ? (
          <Agreement
            key={row.brand}
            row={row}
            view={ready}
            accounts={b.accounts.filter((a) => a.brand === row.brand)}
            sending={sending}
            error={error}
            cancel={() => {
              edit(null);
              setError("");
              heading.current?.focus();
            }}
            agree={(choice) =>
              void change(
                {
                  op: "agree",
                  confirmed: true,
                  brand: row.brand,
                  provider: ready.provider!,
                  ...choice,
                },
                "Automatic reminders are on for " + row.brand + ".",
              )
            }
          />
        ) : (
          <div className="box" key={row.brand}>
            <h4>{row.brand}</h4>
            <p>
              {row.on
                ? (row.paused ? "Paused with the brand" : "On") +
                  (row.until ? " until " + endLabel(row.until) : "") +
                  " · " +
                  many(row.accounts.length, "account") +
                  " · " +
                  clock(row.hour) +
                  " · up to " +
                  many(row.perWeek, "post") +
                  " a week each"
                : "Off"}
            </p>
            {row.on && (
              <p>
                Today {row.today} of {many(ready.perDay, "AI request")}.
              </p>
            )}
            {row.missing === "profile" && (
              <p>
                This needs a brand profile named {row.brand}.{" "}
                <a href="/brands">Open Brands</a>
              </p>
            )}
            {row.missing === "draft-only" && (
              <p>
                Automatic work for this brand has to be on and not paused.{" "}
                <a href="/brands">Open Brands</a>
              </p>
            )}
            <div className="line">
              {!row.missing && (
                <button
                  aria-label={
                    (row.on ? "Change" : "Set up") +
                    ": automatic reminders for " +
                    row.brand
                  }
                  disabled={sending}
                  onClick={() => {
                    setNote("");
                    setError("");
                    edit(row.brand);
                  }}
                >
                  {row.on ? "Change" : "Set up"}
                </button>
              )}
              {row.on && (
                <button
                  aria-label={"Turn off: automatic reminders for " + row.brand}
                  disabled={sending}
                  onClick={() =>
                    void change(
                      { op: "off", brand: row.brand },
                      "Turned off. Reminders that exist stay.",
                    )
                  }
                >
                  Turn off
                </button>
              )}
            </div>
          </div>
        ),
      )}
      {unread.length > 0 && (
        <div className="box">
          <p>
            {many(unread.length, "reminder")} that Veyra set{" "}
            {unread.length === 1 ? "is" : "are"} not read yet.
          </p>
          <div className="line">
            <button
              onClick={() =>
                save({ op: "pause", ids: unread.map((p) => p.id) }, () =>
                  heading.current?.focus(),
                )
              }
            >
              Pause unread reminders
            </button>
          </div>
        </div>
      )}
      {!!ready?.failed.length && (
        <div className="box">
          <h4>Posts without versions</h4>
          <p>
            The AI gave no usable answer. Veyra does not ask again by itself,
            because the request may have been billed.
          </p>
          {ready.failed.map((row) => (
            <div className="work-row" key={row.topic}>
              <div>
                <b>{row.title}</b>
                <p>{row.brand}</p>
              </div>
              <button
                aria-label={"Write versions: " + row.title}
                onClick={() => write(row.topic, row.brand)}
              >
                Write versions
              </button>
              <button
                aria-label={"Dismiss: " + row.title}
                disabled={sending}
                onClick={() =>
                  void change({ op: "dismiss", topic: row.topic }, "Dismissed.")
                }
              >
                Dismiss
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

type Choice = { accounts: string[]; hour: number; perWeek: number };
function Agreement({
  row,
  view,
  accounts,
  sending,
  error,
  cancel,
  agree,
}: {
  row: BrandReminders;
  view: RemindersView;
  accounts: Account[];
  sending: boolean;
  error: string;
  cancel: () => void;
  agree: (choice: Choice) => void;
}) {
  const [chosen, choose] = useState(row.accounts);
  const [hour, setHour] = useState(row.hour);
  const [perWeek, setPerWeek] = useState(row.perWeek);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const full = chosen.length >= 6;
  return (
    <form
      className="box"
      aria-labelledby="reminders-agreement"
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending && chosen.length)
          agree({ accounts: chosen, hour, perWeek });
      }}
    >
      <h4 id="reminders-agreement" ref={heading} tabIndex={-1}>
        Prepare posts for {row.brand}
      </h4>
      <fieldset>
        <legend>Accounts, 1 to 6</legend>
        {accounts.map((a) => (
          <label className="line" key={a.id}>
            <input
              type="checkbox"
              checked={chosen.includes(a.id)}
              disabled={
                !takesText(a) || (full && !chosen.includes(a.id)) || sending
              }
              onChange={(event) =>
                choose(
                  event.target.checked
                    ? [...chosen, a.id]
                    : chosen.filter((id) => id !== a.id),
                )
              }
            />
            <span>
              {label(a)}
              {!takesText(a) &&
                " · Not yet: " +
                  networks[a.network] +
                  " needs an image or a video"}
              {takesText(a) && a.paused && " · Paused, so it is left out"}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="line">
        <label>
          Time · MYT
          <select
            value={hour}
            disabled={sending}
            onChange={(event) => setHour(Number(event.target.value))}
          >
            {hours.map((h) => (
              <option key={h} value={h}>
                {clock(h)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Posts a week for each account
          <select
            value={perWeek}
            disabled={sending}
            onChange={(event) => setPerWeek(Number(event.target.value))}
          >
            {[1, 2, 3, 4, 5, 6, 7].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
      </div>
      {view.provider ? (
        <p>
          Destination: {view.provider.provider} · {view.provider.modelId}
        </p>
      ) : (
        <p role="alert">No AI model is configured.</p>
      )}
      <p>Each approved Post sends one request, five minutes later, with:</p>
      <ul>
        <li>the title and text of the Post</li>
        <li>the network and language of each account, without its name</li>
        <li>the whole brand profile</li>
      </ul>
      <p>
        At most {view.perDay} requests a day for this brand. Veyra does not know
        what a request costs, so set a cost limit in your AI gateway or at the
        provider.
        {row.until &&
          " This ends with the brand's automatic work on " +
            endLabel(row.until) +
            "."}
      </p>
      <details>
        <summary>Instructions sent with it</summary>
        <pre>1. {view.prompt}</pre>
      </details>
      {error && <p role="alert">{error}</p>}
      <div className="line">
        <button type="button" disabled={sending} onClick={cancel}>
          Cancel
        </button>
        <button
          className="primary"
          disabled={sending || !chosen.length || !view.provider}
        >
          {sending ? "Saving…" : "Agree and turn on"}
        </button>
      </div>
    </form>
  );
}
