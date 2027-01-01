"use client";

import { useEffect, useRef, useState } from "react";
import type { Format, StudioExampleAction, StudioExampleCheck, StudioWordCheck } from "@veyra/contracts";

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
/** Absent or null unless the run waits for this decision; anything else must be complete. */
export function validExample(value: unknown): boolean {
  return value === undefined || value === null || (record(value) && typeof value.candidateId === "string" && typeof value.text === "string" &&
    (value.answer === undefined || typeof value.answer === "string") && (value.wantedAnswer === undefined || value.wantedAnswer === null || typeof value.wantedAnswer === "string") &&
    (value.corrections === undefined || (Array.isArray(value.corrections) && value.corrections.every(text => typeof text === "string"))) &&
    (value.wanted === undefined || value.wanted === null || typeof value.wanted === "string") && (value.subject === undefined || value.subject === null || typeof value.subject === "string") && (value.comparedOn === null || typeof value.comparedOn === "string") &&
    Array.isArray(value.unfamiliar) && value.unfamiliar.every(word => typeof word === "string") &&
    Array.isArray(value.sources) && value.sources.every(s => record(s) && [s.title, s.citation, s.quote].every(text => typeof text === "string")));
}

export function validWords(value: unknown): boolean {
  const list = (item: unknown) => item === undefined || (Array.isArray(item) && item.every(text => typeof text === "string"));
  return value === undefined || value === null || (record(value) && (value.untold === undefined || typeof value.untold === "string") && list(value.wider) && list(value.copied) &&
    (value.long === undefined || (record(value.long) && [value.long.count, value.long.of, value.long.limit].every(Number.isSafeInteger))) && (value.answer === undefined || typeof value.answer === "string") && (value.repeats === undefined || (Array.isArray(value.repeats) && value.repeats.every(text => typeof text === "string"))) &&
    (value.avoided === undefined || (Array.isArray(value.avoided) && value.avoided.every(text => typeof text === "string"))) && Array.isArray(value.unfamiliar) && value.unfamiliar.every(word => typeof word === "string") &&
    Array.isArray(value.typos) && value.typos.every(typo => record(typo) && typeof typo.word === "string" && typeof typo.meant === "string"));
}

/** Hints for the finished copy. They point at words and repeats to read again and never block anything. */
export function StudioWords({ words }: { words: StudioWordCheck }) {
  const repeats = words.repeats ?? [];
  const avoided = words.avoided ?? [];
  const wider = words.wider ?? [];
  const copied = words.copied ?? [];
  const found = words.typos.length + words.unfamiliar.length + repeats.length + avoided.length + wider.length + copied.length > 0 || words.long !== undefined || words.untold !== undefined;
  if (words.answer === undefined && !found) return null;
  return <section aria-label="Words to check">
    {words.answer !== undefined && <><h3>The answer you approved</h3><blockquote>{words.answer}</blockquote><p>Check that both the post and the video really say this.</p></>}
    {found && <h3>Words to check</h3>}
    {words.untold !== undefined && <p><strong>Your example is missing:</strong> nothing in the draft clearly tells “{words.untold}”. It may use other words.</p>}
    {wider.length > 0 && <><p><strong>Stronger than its source?</strong> None of the quotes behind these says it this broadly:</p><ul>{wider.map(text => <li key={text}>“{text}”</li>)}</ul></>}
    {words.typos.length > 0 && <><p><strong>Possible typos</strong> in the post, script or drawings:</p>
      <ul>{words.typos.map(typo => <li key={typo.word}><strong>{typo.word}</strong>: did it mean “{typo.meant}”?</li>)}</ul></>}
    {avoided.length > 0 && <p><strong>Uses words this brand avoids:</strong> {avoided.join(", ")}</p>}
    {repeats.length > 0 && <><p><strong>Said twice</strong> in the post:</p><ul>{repeats.map((text, i) => <li key={i}>“{text}”</li>)}</ul></>}
    {copied.length > 0 && <><p><strong>Same words as a source:</strong></p><ul>{copied.map(text => <li key={text}>“{text}”</li>)}</ul></>}
    {words.long && <p><strong>Long sentences:</strong> {words.long.count} of {words.long.of} in the post have more than {words.long.limit} words.</p>}
    {words.unfamiliar.length > 0 && <details><summary>{words.unfamiliar.length} {words.unfamiliar.length === 1 ? "word" : "words"} not in the sources the AI read</summary>
      <p>{words.unfamiliar.join(", ")}</p><p>Most are harmless. Look for a thing, name or number that nobody gave the AI.</p></details>}
  </section>;
}

/** The one decision before any copy, voice or video is made: the answer and the example it is told with. */
export function StudioExample({ example, format, remaining, pending, onDecide }: {
  example: StudioExampleCheck;
  format: Format;
  remaining: number;
  pending: boolean;
  onDecide: (decision: StudioExampleAction["decision"], text?: { wish?: string; answer?: string; fix?: string }) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [wish, setWish] = useState("");
  const wanted = wish.trim().replace(/\s+/g, " ");
  const [point, setPoint] = useState("");
  const wantedAnswer = point.trim().replace(/\s+/g, " ");
  const [mistake, setMistake] = useState("");
  const fix = mistake.trim().replace(/\s+/g, " ");
  useEffect(() => { heading.current?.focus(); }, [example.candidateId]);
  // Another brief still has to leave room for the writing that follows it.
  const another = remaining >= (format === "Both" ? 3 : 2);
  return <section aria-label="Check the example" className="run-consent">
    <h3 ref={heading} tabIndex={-1}>Is this right?</h3>
    <p>Everything after this is built on it. Nothing has been written or recorded yet.</p>
    {example.answer !== undefined && <><h4>The answer it will give</h4>
      {example.wantedAnswer && <p>You asked it to say: <strong>{example.wantedAnswer}</strong></p>}
      {(example.corrections ?? []).map(text => <p key={text}>You asked to fix: <strong>{text}</strong></p>)}
      <blockquote>{example.answer}</blockquote></>}
    <h4>The example it will use</h4>
    {example.wanted && <p>You asked for: <strong>{example.wanted}</strong></p>}
    {example.subject && <p>About: <strong>{example.subject}</strong></p>}
    <blockquote>{example.text}</blockquote>
    {example.comparedOn !== null && <p>Everything is compared on: <strong>{example.comparedOn}</strong></p>}
    {example.unfamiliar.length > 0 && <p><strong>Not in the sources the AI read: {example.unfamiliar.join(", ")}.</strong> It may have added this itself, so check that it is true.</p>}
    <h4>What your sources say</h4>
    {example.sources.length === 0 && <p>This example names no source. Check it yourself before using it.</p>}
    {example.sources.map((source, i) => <div key={i}><strong>{source.title}</strong><p>{source.citation}</p><blockquote>{source.quote}</blockquote></div>)}
    <div className="outputs-actions">
      <button type="button" className="primary" disabled={pending} onClick={() => onDecide("use")}>Looks right, continue</button>
      <button type="button" className="secondary" disabled={pending || !another} onClick={() => onDecide("another")}>Ask for another example</button>
    </div>
    <form onSubmit={event => { event.preventDefault(); if (another && !pending && wanted) onDecide("wish", { wish: wanted }); }}>
      <label>Or name the example you want
        <input value={wish} maxLength={80} disabled={pending || !another} placeholder="a Word document" onChange={event => setWish(event.target.value)} /></label>
      <button type="submit" className="secondary" disabled={pending || !another || !wanted}>Ask for this one</button>
      <p>These words are sent to the AI. You will see its new example here before anything is made.</p>
    </form>
    {example.answer !== undefined && <form onSubmit={event => { event.preventDefault(); if (another && !pending && (wantedAnswer || fix)) onDecide("answer", { ...(wantedAnswer ? { answer: wantedAnswer } : {}), ...(fix ? { fix } : {}) }); }}>
      <label>Or say what the answer should be
        <textarea rows={3} value={point} maxLength={200} disabled={pending || !another} placeholder="Say which one is safer, and why" onChange={event => setPoint(event.target.value)} /></label>
      <label>What is true instead (it will not be mentioned)
        <textarea rows={3} value={mistake} maxLength={200} disabled={pending || !another} placeholder="16 characters is advice, not a rule" onChange={event => setMistake(event.target.value)} /></label>
      <button type="submit" className="secondary" disabled={pending || !another || !(wantedAnswer || fix)}>Write it again</button>
      <p>These words are sent to the AI, which keeps the example. It can only say what your sources support.</p>
    </form>}
    <p>{another ? "Asking again uses one more completion. An example you replace stays out of the post and the video." : "Too few completions remain to ask for another. Stop and resume to approve more."}</p>
  </section>;
}
