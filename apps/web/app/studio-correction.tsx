"use client";

import { useEffect, useRef } from "react";
import type { StudioEditAction } from "@veyra/contracts";

type Part = StudioEditAction["part"];
/** The one text being corrected, with the version and words it had when it was opened. */
export type Correction = Pick<StudioEditAction, "part" | "index" | "text" | "candidateId"> & { original: string };
/** A spoken line is stored as one line, however it was typed or pasted. A paragraph keeps its line breaks. */
export const correctedText = ({ part, text }: { part: Part; text: string }): string => part === "scene" ? text.trim().replace(/\s+/g, " ") :
  text.trim().replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n");
export const correctionChanged = (value: Correction): boolean => {
  const text = correctedText(value);
  return text !== "" && text !== correctedText({ part: value.part, text: value.original });
};

/** Opens one paragraph or scene for the creator's own words. */
export function StudioCorrection({ part, index, original, candidateId, hint, limit, value, disabled, frozen, pending, onChange, onSave }: {
  part: Part;
  index: number;
  original: string;
  /** The version these words belong to. */
  candidateId: string;
  /** Starts of a paragraph, so the right one is easy to find. */
  hint?: string;
  /** Longest text that still fits beside the rest. */
  limit: number;
  value: Correction | null;
  disabled: boolean;
  /** The words were sent and the answer was lost, so they stay as sent until that is settled. */
  frozen: boolean;
  pending: boolean;
  onChange: (value: Correction | null) => void;
  onSave: (value: Correction) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null), opener = useRef<HTMLButtonElement>(null), returning = useRef(false);
  const open = value !== null && value.part === part && value.index === index && value.candidateId === candidateId;
  const name = `${part} ${index + 1}`;
  useEffect(() => { if (open) { returning.current = true; field.current?.focus(); } }, [open]);
  // Saving or cancelling removes the form, so focus goes back to where it was opened.
  useEffect(() => { if (value === null && !pending && returning.current) { returning.current = false; opener.current?.focus(); } }, [value, pending]);
  if (!open) {
    // Another correction in progress is saved or cancelled first, so its words are never lost.
    return <button ref={opener} type="button" className="secondary" disabled={pending || value !== null} onClick={() => onChange({ part, index, candidateId, original, text: original })}>Correct {name}{hint ? ` · ${hint}` : ""}</button>;
  }
  return <form onSubmit={event => { event.preventDefault(); if (!disabled && correctionChanged(value)) onSave(value); }}>
    <label>New text for {name}
      <textarea ref={field} aria-label={`New text for ${name}`} value={value.text} maxLength={limit} readOnly={frozen} disabled={pending} onChange={event => onChange({ ...value, text: event.target.value })} /></label>
    <p>{part === "scene"
      ? "Only this scene is recorded again; then the video is rebuilt. The short copy changes with it. The drawing stays the same, so check that it still fits."
      : "Only the post changes. The video keeps its own words."} Saving sends nothing to the AI. Your words are not checked against the sources shown.</p>
    <div className="outputs-actions">
      <button type="submit" className="primary" disabled={disabled || !correctionChanged(value)}>Save correction</button>
      <button type="button" className="secondary" disabled={pending || frozen} onClick={() => onChange(null)}>Cancel correction</button>
    </div>
  </form>;
}

/** Typed words whose paragraph or scene has changed or gone. They are kept to copy, never saved over newer text. */
export function UnsavedCorrection({ value, pending, onDiscard }: { value: Correction; pending: boolean; onDiscard: () => void }) {
  return <section aria-label="Unsaved correction">
    <h3>Unsaved correction</h3>
    <p>The text of {value.part} {value.index + 1} changed or can no longer be corrected here. Copy your words if you still need them, then open it again.</p>
    <textarea aria-label="Your unsaved words" readOnly value={value.text} />
    <button type="button" className="secondary" disabled={pending} onClick={onDiscard}>Discard my words</button>
  </section>;
}
