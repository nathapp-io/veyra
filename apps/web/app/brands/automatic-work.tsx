"use client";
import { useEffect, useRef, useState } from "react";
import type { AutomationTerms, Brand, BrandAutomation } from "@veyra/contracts";
import { dayLabel } from "../social/dates";
import { agree, AutomationError, inputNames, readTerms } from "../use-automation";

const DAY = 86_400_000;
const times = (n: number, one: string) => n + " " + one + (n === 1 ? "" : "s");
/** A date in Malaysia, the way the API counts days. */
const dateIn = (days: number) => new Date(Date.now() + 8 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
/** Noon in Malaysia, so the label names the date itself. */
export const endLabel = (until: string) => dayLabel(until + "T04:00:00Z");

/** What a brand does by itself, with the one or two things to change about it. */
export function AutomaticWork({ brand, row, disabled, onAgree, onOff, onContinue }: {
  brand: Brand;
  row: BrandAutomation | undefined;
  disabled: boolean;
  onAgree: () => void;
  onOff: () => void;
  onContinue: () => void;
}) {
  const label = (action: string) => `${action}: automatic work for ${brand.name}`;
  const setup = (text: string, className = "secondary") => (
    <button type="button" className={className} disabled={disabled} aria-label={label(text)} onClick={onAgree}>
      {text}
    </button>
  );
  return (
    <section className="automatic-work" aria-label={"Automatic work for " + brand.name}>
      {!row ? (
        <p>Automatic work: Off</p>
      ) : (
        <>
          <p>
            Automatic work:{" "}
            {row.state === "on" ? `Draft only until ${endLabel(row.until)}` : row.state === "ended" ? `Ended on ${endLabel(row.until)}` : "Paused"}
          </p>
          {row.reminders && <p>Approved Posts are also prepared for Social. <a href="/social?section=Automatic+reminders">Automatic reminders</a></p>}
          {row.pause === "unanswered" && <p>The AI did not answer two {row.reminders ? "requests" : "drafts"} in a row. Your gateway&apos;s cost limit may be reached.</p>}
          {row.pause === "changed" && <p>The AI model or what it is sent is no longer what you agreed to.</p>}
          <p className="info">
            Today {row.today} of {times(row.perDay, "draft")}, {times(row.requestsToday, "AI request")}. {times(row.requestsMonth, "AI request")} in 30 days.
          </p>
        </>
      )}
      <div className="brand-actions">
        {!row ? setup("Set up") : row.state === "ended" ? setup("Renew") : row.pause === "changed" ? setup("Review again") : row.pause === "unanswered" ? (
          <button type="button" className="secondary" disabled={disabled} aria-label={label("Continue")} onClick={onContinue}>
            Continue
          </button>
        ) : setup("Change")}
        {row && (
          <button type="button" className="secondary" disabled={disabled} aria-label={label("Turn off")} onClick={onOff}>
            Turn off
          </button>
        )}
      </div>
    </section>
  );
}

/** The one agreement that lets Veyra start drafts for a brand. */
export function Agreement({ brand, row, onCancel, onAgreed }: {
  brand: Brand;
  row: BrandAutomation | undefined;
  onCancel: () => void;
  onAgreed: (rows: BrandAutomation[]) => void;
}) {
  const [terms, setTerms] = useState<AutomationTerms | "failed" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [perDay, setPerDay] = useState(row?.perDay ?? 3);
  const [until, setUntil] = useState(row && row.state !== "ended" && row.until >= dateIn(0) ? row.until : dateIn(30));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  useEffect(() => {
    let current = true;
    setTerms(null);
    void readTerms().catch(() => "failed" as const).then((next) => { if (current) setTerms(next); });
    return () => { current = false; };
  }, [attempt]);
  const ready = terms !== null && terms !== "failed" && terms.provider !== null ? terms : null;
  const dated = until >= dateIn(0) && until <= dateIn(90);

  async function confirm() {
    if (!ready || saving) return;
    if (!dated) { setError("Choose an end date from today to 90 days ahead."); return; }
    setSaving(true);
    setError("");
    try {
      onAgreed(await agree(brand.id, { confirmed: true, perDay, until, provider: ready.provider!, inputs: ready.inputs }));
    } catch (cause) {
      const status = cause instanceof AutomationError ? cause.status : 0;
      setError(status === 409 ? "The AI model changed. Read the agreement again before confirming." : status === 404 ? "This brand was deleted." : "Automatic work was not turned on. Try again.");
      if (status === 409) setAttempt((n) => n + 1);
      setSaving(false);
    }
  }

  return (
    <form className="brand-form panel" noValidate aria-labelledby="agreement-heading" onSubmit={(event) => { event.preventDefault(); void confirm(); }}>
      <h2 id="agreement-heading" ref={heading} tabIndex={-1}>Let Veyra draft for {brand.name}</h2>
      <p>
        Veyra starts drafts for the topics you pick, without asking each time. A draft stops at its example and waits for you on Review. Veyra never checks a source, accepts an example, saves, approves or publishes.
      </p>
      {terms === null ? <p className="info">Reading what is sent…</p> : terms === "failed" ? (
        <div role="alert"><p>What is sent could not be read.</p><button type="button" className="secondary" onClick={() => setAttempt((n) => n + 1)}>Retry</button></div>
      ) : terms.provider === null ? <p role="alert">No AI model is configured, so nothing can be turned on.</p> : (
        <>
          <p>Destination: {terms.provider.provider} · {terms.provider.modelId}</p>
          <div>
            <p>Each draft may send:</p>
            <ul>{terms.inputs.map((input) => <li key={input}>{inputNames[input] ?? input}</li>)}</ul>
          </div>
          <details><summary>Instructions sent with it</summary>{terms.prompts.map((prompt) => <pre key={prompt.number}>{prompt.number}. {prompt.stage}: {prompt.template}</pre>)}</details>
          <div className="field">
            <label htmlFor="per-day">Drafts a day</label>
            <select id="per-day" value={perDay} disabled={saving} aria-describedby="per-day-hint" onChange={(event) => setPerDay(Number(event.target.value))}>
              {Array.from({ length: 10 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
            </select>
            <p className="info" id="per-day-hint">
              At most {perDay * terms.completions} AI requests a day, {terms.completions} for each draft. Veyra does not know what a request costs, so set a cost limit in your AI gateway or at the provider.
            </p>
          </div>
          <div className="field">
            <label htmlFor="until">Last day</label>
            <input id="until" type="date" value={until} min={dateIn(0)} max={dateIn(90)} disabled={saving} aria-invalid={!dated} aria-describedby="until-hint" onChange={(event) => setUntil(event.target.value)} />
            <p className="info" id="until-hint">Malaysia time, at most 90 days ahead. You can turn it off at any time.</p>
          </div>
        </>
      )}
      {error !== "" && <p role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="secondary" disabled={saving} onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary" disabled={saving || !ready}>{saving ? "Saving…" : "Agree and turn on"}</button>
      </div>
    </form>
  );
}
