import { useEffect, useRef, useState } from "react";
import type { TelegramNotices, TelegramProblem } from "@veyra/contracts";
import { NoticesError, testNotices, turnNotices } from "../use-notices";

const why: Record<TelegramProblem, string> = {
  refused: "Telegram refused the message. Check the bot token and the chat number on the server, and that you started a chat with the bot. Then restart the server or send a test.",
  unreachable: "Telegram could not be reached. Veyra tries again by itself.",
};

/** Turns the Telegram messages on and off. The secrets stay on the server. */
export function TelegramLine({ notices, reload, apply }: { notices: TelegramNotices | "failed" | null; reload: () => Promise<void>; apply: (next: TelegramNotices) => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const terms = useRef<HTMLHeadingElement>(null);
  /** The button that had focus is gone after a change. */
  const moved = useRef(false);

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    (asking ? terms : heading).current?.focus();
  }, [asking, notices]);

  function ask(open: boolean) {
    moved.current = true;
    setNote("");
    setAsking(open);
  }
  async function run(work: () => Promise<string>, failed: string) {
    if (busy) return;
    setBusy(true);
    setNote("");
    try {
      setNote(await work());
    } catch (error) {
      setNote(error instanceof NoticesError && error.status === 429 ? "Wait ten seconds before the next test." : failed);
      if (!(error instanceof NoticesError && error.status === 429)) void reload();
    } finally {
      setBusy(false);
    }
  }
  async function again() {
    await reload();
    heading.current?.focus();
  }
  const turn = (on: boolean) => run(async () => {
    const next = await turnNotices(on);
    moved.current = true;
    setAsking(false);
    apply(next);
    return on ? "Telegram messages are on. What already waits is not sent." : "Telegram messages are off.";
  }, on ? "Telegram messages were not turned on. Try again." : "Telegram messages were not turned off. Try again.");
  const test = () => run(async () => {
    const result = await testNotices();
    apply(result.notices);
    return result.sent ? "Telegram took the test message." : result.problem === "refused" ? why.refused : "Telegram could not be reached. Try again later.";
  }, "The test was not sent. Try again.");

  if (notices === null) return null;
  const state = notices === "failed" ? "failed" : notices.state;
  return (
    <section className="telegram-line panel" aria-label="Telegram">
      <h2 ref={heading} tabIndex={-1}>
        Telegram <span className="muted">{{ failed: "not checked", unset: "not set up", off: "off", on: "on" }[state]}</span>
      </h2>
      {state === "failed" && (
        <>
          <p>It could not be checked whether Telegram messages are on.</p>
          <button type="button" className="secondary" onClick={() => void again()}>Check again</button>
        </>
      )}
      {state === "unset" && (
        <details>
          <summary>How to set it up</summary>
          <ol>
            <li>In Telegram, write to <strong>@BotFather</strong>, create a bot and copy its token.</li>
            <li>Open a chat with your new bot and send it any message.</li>
            <li>Find the number of your own chat. The guide in the README shows how.</li>
            <li>Set <code>VEYRA_TELEGRAM_BOT_TOKEN</code> and <code>VEYRA_TELEGRAM_CHAT_ID</code> for the API on the server, and restart it.</li>
          </ol>
          <p>The token is never entered on this page.</p>
        </details>
      )}
      {notices !== "failed" && state === "on" && notices.problem && <p className="alert">{why[notices.problem]}</p>}
      {state === "on" && <p>Veyra writes when an example, a draft or a cut waits for you, or when automatic work stops.</p>}
      {state === "off" && !asking && <p>Veyra can write to you when something starts to wait.</p>}
      {asking && state === "off" && notices !== "failed" && (
        <div className="telegram-terms">
          <h3 ref={terms} tabIndex={-1}>What Veyra sends</h3>
          <ul>
            <li>To your own bot, through api.telegram.org. Telegram can read these messages.</li>
            <li>Numbers and kinds only. Never a title, a brand or a text.</li>
            <li>After something waited for five minutes, at most one message in 30 minutes, and none from 22:00 to 08:00 Malaysia time.</li>
          </ul>
          <p>A message looks like this:</p>
          <pre>{notices.example}</pre>
        </div>
      )}
      {(state === "on" || state === "off") && (
        <div className="review-actions">
          {state === "on" && <button type="button" className="secondary" aria-disabled={busy} onClick={() => void turn(false)}>Turn off</button>}
          {state === "off" && !asking && <button type="button" className="secondary" onClick={() => ask(true)}>Turn on…</button>}
          {state === "off" && asking && (
            <>
              <button type="button" className="primary" aria-disabled={busy} onClick={() => void turn(true)}>Turn on</button>
              <button type="button" className="secondary" aria-disabled={busy} onClick={() => { if (!busy) ask(false); }}>Cancel</button>
            </>
          )}
          <button type="button" className="secondary" aria-disabled={busy} onClick={() => void test()}>Send a test message</button>
        </div>
      )}
      <p role="status">{note}</p>
    </section>
  );
}
