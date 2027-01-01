import { useEffect, useRef, useState } from "react";
import type { Account, Delivery, ReadyCheck, ReadyMedia, ReadyPost, SocialView } from "@veyra/contracts";
import type { DeliveryDrafts } from "./delivery-editor";
import { networks, request, type Save } from "./shared";

export type Ready = Map<string, ReadyPost> | "failed" | null;
const names: Record<ReadyCheck["check"], string> = {
  length: "Length",
  hashtags: "Hashtags",
  mentions: "Mentions",
  leftovers: "Leftovers",
  facts: "Facts",
  avoided: "Avoided words",
  repeats: "Repeats",
  source: "Source",
  label: "AI label",
  description: "Image description",
  captions: "Captions",
};
const results = { fix: "To fix", look: "Look at", unknown: "Could not check", fine: "Fine" };
const order = Object.keys(results) as (keyof typeof results)[];

/** The checks of every open post. They follow the board and never hold it up. */
export function useReady(board: SocialView, secret: string, active: boolean) {
  const [state, set] = useState<{ board: SocialView; ready: Ready }>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!active) return;
    const stop = new AbortController();
    request<ReadyPost[]>("social/ready", secret, undefined, stop.signal)
      .then((rows) => {
        if (!Array.isArray(rows)) throw Error();
        set({ board, ready: new Map(rows.map((row) => [row.id, row])) });
      })
      .catch(() => {
        if (!stop.signal.aborted) set({ board, ready: "failed" });
      });
    return () => stop.abort();
  }, [board, secret, active, attempt]);
  // An older answer describes an older post. It only keeps an open list in place meanwhile.
  return { ready: state?.board === board ? state.ready : null, before: state?.ready instanceof Map ? state.ready : null, again: () => {
      set(undefined);
      retry((n) => n + 1);
    } };
}

/** One line for the whole list. Anything that could not run is always named. */
export function verdict(checks: ReadyCheck[]): string {
  const count = (result: ReadyCheck["result"]) => checks.filter((check) => check.result === result).length;
  const [fix, look, unknown] = [count("fix"), count("look"), count("unknown")];
  return (
    [fix && fix + " to fix", look && look + " to look at", unknown && unknown + " could not be checked"].filter(Boolean).join(" · ") || "Ready"
  );
}
export const blocked = (ready: Ready, id: string) =>
  !(ready instanceof Map) || !ready.has(id) || ready.get(id)!.checks.some(({ result }) => result === "fix");
/** What the live confirmation repeats. */
export const reminders = (ready: Ready, id: string) =>
  ready instanceof Map ? (ready.get(id)?.checks ?? []).filter(({ result }) => result === "look" || result === "unknown").map(({ text }) => text) : [];

function LabelSetting({ post, media, save, done }: { post: Delivery; media: ReadyMedia; save: Save; done: () => void }) {
  const [asking, ask] = useState(false);
  const [reason, write] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (asking) field.current?.focus();
  }, [asking]);
  const choose = (on: boolean, why?: string) =>
    save({ op: "label", id: post.id, of: media.of, on, ...(why ? { reason: why } : {}) }, done);
  const yes = (
    <button type="button" onClick={() => choose(true)}>
      Label as made with AI
    </button>
  );
  if (media.label === "undecided")
    return (
      <div className="line">
        {yes}
        <button type="button" onClick={() => choose(false)}>
          No label
        </button>
      </div>
    );
  if (media.label === "off")
    return (
      <div className="line">
        {media.reason && <span>Reason · {media.reason}</span>}
        {yes}
      </div>
    );
  if (!asking)
    return (
      <div className="line">
        <button type="button" onClick={() => (media.origin === "made" ? ask(true) : choose(false))}>
          Switch the AI label off{media.origin === "made" ? "…" : ""}
        </button>
      </div>
    );
  return (
    <form
      className="line"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim()) choose(false, reason.trim());
      }}
    >
      <label>
        Why does it need no label?
        <input ref={field} required maxLength={200} value={reason} onChange={(e) => write(e.target.value)} />
      </label>
      <button disabled={!reason.trim()}>Switch off</button>
      <button
        type="button"
        onClick={() => {
          ask(false);
          done();
        }}
      >
        Keep the label
      </button>
    </form>
  );
}

function Description({ post, media, drafts, save, done }: { post: Delivery; media: ReadyMedia; drafts: DeliveryDrafts; save: Save; done: () => void }) {
  // Kept with the other open edits, so a filter or another tab does not lose it.
  const text = drafts.get(post.id).alt ?? media.alt ?? "";
  const write = (value?: string) => drafts.update(post.id, { alt: value === (media.alt ?? "") ? undefined : value });
  const hint = "alt-" + post.id;
  const [note, say] = useState("");
  const size = [...text].length;
  const store = (value: string | null) => save({ op: "describe", id: post.id, of: media.of, text: value }, () => {
      write(undefined);
      done();
    });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        store(text.trim());
      }}
    >
      <label>
        Describe the image
        <textarea aria-describedby={hint} value={text} onChange={(e) => write(e.target.value)} />
      </label>
      <p id={hint} className={size > 1000 ? "warn" : undefined}>{size} of 1000 characters. For people who cannot see it.</p>
      <div className="line">
        <button disabled={size > 1000 || text.trim() === (media.alt ?? "")}>Save description</button>
        {media.alt && (
          <button
            type="button"
            onClick={() =>
              navigator.clipboard.writeText(media.alt!).then(
                () => say("Copied."),
                () => say("Copy failed. Select the text instead."),
              )
            }
          >
            Copy
          </button>
        )}
        {media.alt !== null && (
          <button type="button" onClick={() => store(null)}>
            No description needed
          </button>
        )}
      </div>
      <p role="status">{note}</p>
    </form>
  );
}

export function ReadyLine({ post, account, ready, before, again, pending, drafts, save }: {
  post: Delivery;
  account: Account;
  ready: Ready;
  /** The last list, shown without its result until the new one is here. */
  before: Map<string, ReadyPost> | null;
  again: () => void;
  /** The post has edits that are not saved, and the checks do not know them. */
  pending: boolean;
  drafts: DeliveryDrafts;
  save: Save;
}) {
  const summary = useRef<HTMLElement>(null);
  // The button that had focus is gone after a change.
  const done = () => summary.current?.focus();
  const row = ready === null ? before?.get(post.id) : ready === "failed" ? undefined : ready.get(post.id);
  const waiting = useRef<HTMLParagraphElement>(null);
  /** The creator asked again, so focus follows the answer. */
  const asked = useRef(false);
  useEffect(() => {
    if (!asked.current) return;
    (summary.current ?? waiting.current)?.focus();
    if (ready !== null) asked.current = false;
  }, [ready]);
  if (!row)
    return (
      <p ref={waiting} tabIndex={-1} className="line ready-wait">
        <span role="status">Ready to post · {ready === null ? "Checking…" : "Could not check"}</span>
        {ready !== null && (
          <button
            type="button"
            onClick={() => {
              asked.current = true;
              again();
            }}
          >
            Check again
          </button>
        )}
      </p>
    );
  const { checks, media } = row;
  return (
    <>
      <details className="ready">
        <summary ref={summary}>
          Ready to post · <strong aria-live="polite">{ready === null ? "Checking…" : verdict(checks)}</strong>
        </summary>
        {pending && <p>These checks are about the saved post, not your open edits.</p>}
        {account.language !== "English" && <p>Someone who reads {account.language} should check the wording.</p>}
        <ul>
          {order
            .flatMap((result) => checks.filter((check) => check.result === result))
            .map(({ check, result, text }) => (
              <li key={check} className={"ready-" + result}>
                <strong>{results[result]}</strong> {names[check]}. {text}
              </li>
            ))}
        </ul>
        {checks.some(({ check, result }) => result !== "fine" && ["length", "hashtags", "mentions", "leftovers", "facts", "avoided", "repeats"].includes(check)) && (
          <p>Change the text under Manage post.</p>
        )}
        {media && <LabelSetting key={media.of + media.label} post={post} media={media} save={save} done={done} />}
        {media?.kind === "image" && <Description key={media.of} post={post} media={media} drafts={drafts} save={save} done={done} />}
      </details>
      {media?.label === "on" && !post.dispatch && (
        <p className="ready-step">
          Posting by hand? Switch on the setting for AI-made content in {networks[account.network]} before you post.
        </p>
      )}
    </>
  );
}
