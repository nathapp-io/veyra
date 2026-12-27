"use client";

import { useEffect, useRef } from "react";
import type { Format, StudioExampleAction, StudioExampleCheck } from "@veyra/contracts";

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
/** Absent or null unless the run waits for this decision; anything else must be complete. */
export function validExample(value: unknown): boolean {
  return value === undefined || value === null || (record(value) && typeof value.candidateId === "string" && typeof value.text === "string" &&
    (value.comparedOn === null || typeof value.comparedOn === "string") &&
    Array.isArray(value.unfamiliar) && value.unfamiliar.every(word => typeof word === "string") &&
    Array.isArray(value.sources) && value.sources.every(s => record(s) && [s.title, s.citation, s.quote].every(text => typeof text === "string")));
}

/** The one decision before any copy, voice or video is made from the AI's example. */
export function StudioExample({ example, format, remaining, pending, onDecide }: {
  example: StudioExampleCheck;
  format: Format;
  remaining: number;
  pending: boolean;
  onDecide: (decision: StudioExampleAction["decision"]) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [example.candidateId]);
  // Another brief still has to leave room for the writing that follows it.
  const another = remaining >= (format === "Both" ? 3 : 2);
  return <section aria-label="Check the example" className="run-consent">
    <h3 ref={heading} tabIndex={-1}>Is this example right?</h3>
    <p>Everything after this is built on it. Nothing has been written or recorded yet.</p>
    <blockquote>{example.text}</blockquote>
    {example.comparedOn !== null && <p>Everything is compared on: <strong>{example.comparedOn}</strong></p>}
    {example.unfamiliar.length > 0 && <p><strong>Not in the sources the AI read: {example.unfamiliar.join(", ")}.</strong> It may have added this itself, so check that it is true.</p>}
    <h4>What your sources say</h4>
    {example.sources.length === 0 && <p>This example names no source. Check it yourself before using it.</p>}
    {example.sources.map((source, i) => <div key={i}><strong>{source.title}</strong><p>{source.citation}</p><blockquote>{source.quote}</blockquote></div>)}
    <div className="outputs-actions">
      <button type="button" className="primary" disabled={pending} onClick={() => onDecide("use")}>Use this example</button>
      <button type="button" className="secondary" disabled={pending || !another} onClick={() => onDecide("another")}>Ask for another</button>
    </div>
    <p>{another ? "Asking for another uses one more completion." : "Too few completions remain to ask for another. Stop and resume to approve more."}</p>
  </section>;
}
