import { useEffect, useRef, useState } from "react";
import type { OutputKind, StudioEvidence, StudioOutput, StudioQuote } from "@veyra/contracts";

const states = ["new", "open", "verified", "disputed", "long"];
const outputs = ["Brief", "Post", "Video"];
const text = (value: unknown): value is string => typeof value === "string";
/** An answer the page can trust, or false. */
export function validEvidence(value: unknown, topicId: string, runId: string): value is StudioEvidence {
  const v = value as StudioEvidence;
  return !!v && typeof v === "object" && v.topicId === topicId && v.runId === runId && Number.isSafeInteger(v.version) && text(v.direction) &&
    [null, "topic", "saved", "stopped", "writing"].includes(v.blocked) && Array.isArray(v.quotes) &&
    v.quotes.every(q => !!q && typeof q === "object" && (q.claimId === null || text(q.claimId)) && [q.citation, q.title, q.quote].every(text) &&
      states.includes(q.state) && typeof q.newSource === "boolean" && typeof q.inBrief === "boolean" && Array.isArray(q.usedBy) && q.usedBy.length > 0 && q.usedBy.every(o => outputs.includes(o)));
}

export const quoteKey = ({ claimId, citation, quote }: StudioQuote) => JSON.stringify([claimId, citation, quote]);
export const canTick = ({ state }: StudioQuote) => state === "new" || state === "open";
/** The quotes one draft rests on. Every draft also rests on the Brief. */
const needs = (quotes: StudioQuote[], kind: OutputKind) => quotes.filter(q => q.usedBy.includes("Brief") || q.usedBy.includes(kind));

const names: Record<StudioOutput, string> = { Brief: "the brief", Post: "the Post", Video: "the script" };
const join = (items: string[]) => items.length > 1 ? items.slice(0, -1).join(", ") + " and " + items.at(-1) : items[0];
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const blockedText = {
  topic: "The topic's title, format or style changed since these drafts were written, so they cannot be saved. Prepare the run again to write new ones.",
  saved: "Another version was saved since these drafts were written, so they cannot be saved. Prepare the run again to continue from the saved version.",
  stopped: "This run was stopped, so its drafts cannot be saved.",
  writing: "The script is still being written. The drafts can be saved once it is finished.",
};
const isLink = (value: string) => /^https?:\/\//i.test(value) && URL.canParse(value);

export function CheckEvidence({ evidence, checked, onCheck, picked, available, failed, disabled, onSave }: {
  evidence: StudioEvidence | null; checked: string[]; onCheck: (keys: string[]) => void;
  /** The drafts chosen to save. */
  picked: OutputKind[];
  /** The drafts that exist, a script only with its finished video. */
  available: OutputKind[]; failed: boolean; disabled: boolean; onSave: (quotes: StudioQuote[]) => void;
}) {
  const [asking, setAsking] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null), opener = useRef<HTMLButtonElement>(null);
  const quotes = evidence?.quotes ?? [];
  const ticked = quotes.filter(q => canTick(q) && checked.includes(quoteKey(q)));
  const choice = picked.join() + ticked.map(quoteKey).join() + evidence?.version;
  // A confirmation names an exact choice, so another choice closes it.
  useEffect(() => setAsking(false), [choice]);
  useEffect(() => { if (asking) heading.current?.focus(); }, [asking]);

  const left = picked.map(kind => {
    const own = needs(quotes, kind);
    return { kind, impossible: own.filter(q => q.state === "disputed" || q.state === "long").length,
      open: own.filter(q => canTick(q) && !ticked.includes(q)).length, missing: !available.includes(kind) };
  });
  const ready = evidence !== null && evidence.blocked === null && quotes.length > 0 && picked.length > 0 &&
    left.every(l => !l.impossible && !l.open && !l.missing);
  const currentBrief = ticked.length === 0 && picked.every(kind => needs(quotes, kind).every(q => q.inBrief));
  const newSources = new Set(ticked.filter(q => q.newSource).map(q => q.citation)).size;

  return <section aria-label="Check the evidence" className="check-evidence"><h3>Check the evidence</h3>
    {evidence === null ? <p>{failed ? "What these drafts cite could not be read." : "Reading what these drafts cite…"}</p> : evidence.blocked !== null ? <p>{blockedText[evidence.blocked]}</p> : <>
      <p>Open each source and tick a quote once you found it there. Veyra never visits a source, so only your tick makes a quote a verified claim.</p>
      {[...new Set(quotes.map(q => q.citation))].map(citation => {
        const own = quotes.filter(q => q.citation === citation);
        return <div key={citation} className="evidence-source"><h4>{own[0]!.title}</h4>
          {isLink(citation) ? <a href={citation} target="_blank" rel="noopener noreferrer">{citation}</a> : <p>{citation}</p>}
          <ul>{own.map(q => <li key={quoteKey(q)}><blockquote>{q.quote}</blockquote>
            <p className="info">Used by {join(q.usedBy.map(o => names[o]))}</p>
            {canTick(q) ? <label><input type="checkbox" disabled={disabled} aria-label={`I checked this at the source, ${q.title}: ${q.quote}`} checked={checked.includes(quoteKey(q))}
                onChange={e => onCheck(e.target.checked ? [...checked, quoteKey(q)] : checked.filter(key => key !== quoteKey(q)))} />I checked this at the source</label>
              : q.state === "verified" ? <p>Already verified</p>
              : q.state === "disputed" ? <p>The topic holds this as disputed. Settle it first. <a href={`/?topic=${encodeURIComponent(evidence.topicId)}&section=research`}>Open Research</a></p>
              : <p>Too long to record as a claim. Request a change to use a shorter quote.</p>}
          </li>)}</ul></div>;
      })}
      {quotes.length === 0 && <p>These drafts cite nothing, so they cannot be saved. Request a change to write them from a source.</p>}
      {left.map(l => l.missing ? <p key={l.kind}>{l.kind === "Post" ? "Post: it can be saved once it is written." : "Video: it can be saved once its render is finished."}</p>
        : l.impossible ? <p key={l.kind}>{l.kind}: {count(l.impossible, "quote")} cannot be confirmed.</p>
        : l.open ? <p key={l.kind}>{l.kind}: {count(l.open, "quote")} left to check.</p> : null)}
      {picked.length === 0 && <p>Choose at least one output above.</p>}
      {left.some(l => l.open || l.impossible) && <p>If a quote is not at its source, leave it unticked. Request a change, which uses AI requests, or stop the run.</p>}
      <button ref={opener} className="primary" type="button" disabled={disabled || !ready} onClick={() => setAsking(true)}>Save checked drafts</button>
      {asking && ready && <section aria-label="What will be recorded"><h4 ref={heading} tabIndex={-1}>What will be recorded</h4>
        <ul>
          {newSources > 0 && <li>{count(newSources, "new source")}</li>}
          {ticked.length > 0 && <li>{count(ticked.length, "verified claim")}</li>}
          <li>{currentBrief ? "The current brief is used as it is" : `A new brief with the topic's verified claims. Direction: ${evidence.direction}`}</li>
          {picked.map(kind => <li key={kind}>{kind === "Post" ? "The Post" : "The script and its video"}, as a draft to review</li>)}
        </ul>
        <p>All of it is recorded together. If any part is refused, nothing is.</p>
        <button className="primary" type="button" disabled={disabled} onClick={() => onSave(ticked)}>Record and save</button>
        <button className="secondary" type="button" disabled={disabled} onClick={() => { setAsking(false); opener.current?.focus(); }}>Cancel</button>
      </section>}
    </>}
  </section>;
}
