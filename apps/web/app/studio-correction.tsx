"use client";

import { useEffect, useRef } from "react";
import type { StudioDrawingWords, StudioSceneGraphic } from "@veyra/contracts";

type Part = "paragraph" | "scene";
type Opened = { index: number; /** The version these words belong to. */ candidateId: string };
type TextCorrection = Opened & { part: Part; text: string; original: string };
type DrawingCorrection = Opened & { part: "drawing"; words: StudioDrawingWords; original: StudioDrawingWords };
/** The one text or drawing being corrected, with the version and words it had when it was opened. */
export type Correction = TextCorrection | DrawingCorrection;
/** A spoken line is stored as one line, however it was typed or pasted. A paragraph keeps its line breaks. */
const correctedText = ({ part, text }: { part: Part; text: string }): string => part === "scene" ? text.trim().replace(/\s+/g, " ") :
  text.trim().replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n");
const line = (text: string) => correctedText({ part: "scene", text });
const correctedWords = ({ title, subtitle, items }: StudioDrawingWords): StudioDrawingWords =>
  ({ title: line(title), subtitle: line(subtitle), items: items.map(({ name, text }) => ({ name: line(name), text: line(text) })) });
export const correctionChanged = (value: Correction): boolean => {
  if (value.part === "drawing") return JSON.stringify(correctedWords(value.words)) !== JSON.stringify(correctedWords(value.original));
  const text = correctedText(value);
  return text !== "" && text !== correctedText({ part: value.part, text: value.original });
};
/** The part of an edit action that names the place and carries the words. */
export const correctionBody = (value: Correction) => value.part === "drawing"
  ? { candidateId: value.candidateId, part: value.part, index: value.index, words: correctedWords(value.words) }
  : { candidateId: value.candidateId, part: value.part, index: value.index, text: correctedText(value) };

/** Focus follows a form that opens, and returns to its button when it is saved or cancelled. */
function useReturningFocus<T extends HTMLElement>(open: boolean, value: Correction | null, pending: boolean) {
  const field = useRef<T>(null), opener = useRef<HTMLButtonElement>(null), returning = useRef(false);
  useEffect(() => { if (open) { returning.current = true; field.current?.focus(); } }, [open]);
  useEffect(() => { if (value === null && !pending && returning.current) { returning.current = false; opener.current?.focus(); } }, [value, pending]);
  return { field, opener };
}
type Controls = {
  value: Correction | null;
  disabled: boolean;
  /** The words were sent and the answer was lost, so they stay as sent until that is settled. */
  frozen: boolean;
  pending: boolean;
  onChange: (value: Correction | null) => void;
  onSave: (value: Correction) => void;
};
function Actions({ ready, frozen, pending, onCancel }: { ready: boolean; frozen: boolean; pending: boolean; onCancel: () => void }) {
  return <div className="outputs-actions">
    <button type="submit" className="primary" disabled={!ready}>Save correction</button>
    <button type="button" className="secondary" disabled={pending || frozen} onClick={onCancel}>Cancel correction</button>
  </div>;
}

/** Opens one paragraph or scene for the creator's own words. */
export function StudioCorrection({ part, index, original, candidateId, hint, limit, value, disabled, frozen, pending, onChange, onSave }: Controls & Opened & {
  part: Part;
  original: string;
  /** Starts of a paragraph, so the right one is easy to find. */
  hint?: string;
  /** Longest text that still fits beside the rest. */
  limit: number;
}) {
  const mine = value !== null && value.part === part && value.index === index && value.candidateId === candidateId ? value as TextCorrection : null;
  const { field, opener } = useReturningFocus<HTMLTextAreaElement>(mine !== null, value, pending);
  const name = `${part} ${index + 1}`;
  if (!mine) {
    // Another correction in progress is saved or cancelled first, so its words are never lost.
    return <button ref={opener} type="button" className="secondary" disabled={pending || value !== null} onClick={() => onChange({ part, index, candidateId, original, text: original })}>Correct {name}{hint ? ` · ${hint}` : ""}</button>;
  }
  const ready = !disabled && correctionChanged(mine);
  return <form onSubmit={event => { event.preventDefault(); if (ready) onSave(mine); }}>
    <label>New text for {name}
      <textarea ref={field} aria-label={`New text for ${name}`} value={mine.text} maxLength={limit} readOnly={frozen} disabled={pending} onChange={event => onChange({ ...mine, text: event.target.value })} /></label>
    <p>{part === "scene"
      ? "Only this scene is recorded again; then the video is rebuilt. The short copy changes with it. The drawing stays the same, so check that it still fits."
      : "Only the post changes. The video keeps its own words."} Saving sends nothing to the AI. Your words are not checked against the sources shown.</p>
    <Actions ready={ready} frozen={frozen} pending={pending} onCancel={() => onChange(null)} />
  </form>;
}

/** Opens every word of one scene drawing. A scene without a drawing starts a title card. */
export function StudioDrawingCorrection({ index, drawing, candidateId, value, disabled, frozen, pending, onChange, onSave }: Controls & Opened & { drawing: StudioSceneGraphic | null }) {
  const mine = value !== null && value.part === "drawing" && value.index === index && value.candidateId === candidateId ? value : null;
  const { field, opener } = useReturningFocus<HTMLInputElement>(mine !== null, value, pending);
  if (!mine) {
    const original: StudioDrawingWords = { title: drawing?.title ?? "", subtitle: drawing?.subtitle ?? "", items: drawing?.items ?? [] };
    return <button ref={opener} type="button" className="secondary" disabled={pending || value !== null} onClick={() => onChange({ part: "drawing", index, candidateId, original, words: original })}>Correct drawing {index + 1}</button>;
  }
  const { words } = mine;
  // An answer drawing is nothing without its texts; elsewhere they may stay empty.
  const texts = drawing?.layout.startsWith("ask") ?? false;
  const complete = words.title.trim() !== "" && words.items.every(item => item.name.trim() !== "" && (!texts || item.text.trim() !== ""));
  const change = (next: Partial<StudioDrawingWords>) => onChange({ ...mine, words: { ...words, ...next } });
  const item = (at: number, next: Partial<StudioDrawingWords["items"][number]>) => change({ items: words.items.map((old, i) => i === at ? { ...old, ...next } : old) });
  const ready = !disabled && complete && correctionChanged(mine);
  const input = (label: string, text: string, maxLength: number, set: (text: string) => void, first = false) =>
    <label key={label}>{label}<input ref={first ? field : undefined} type="text" value={text} maxLength={maxLength} readOnly={frozen} disabled={pending} onChange={event => set(event.target.value)} /></label>;
  return <form aria-label={`New words for drawing ${index + 1}`} onSubmit={event => { event.preventDefault(); if (ready) onSave(mine); }}>
    {drawing === null && <p>This scene has no drawing and shows a plain title. Your words make a title card.</p>}
    {input("Title", words.title, 40, title => change({ title }), true)}
    {input("Subtitle", words.subtitle, 60, subtitle => change({ subtitle }))}
    {words.items.map((entry, at) => [input(`Name ${at + 1}`, entry.name, 30, name => item(at, { name })), input(`Text ${at + 1}`, entry.text, 60, text => item(at, { text }))])}
    <p>Only this drawing is made again; then the video is rebuilt. The spoken words stay the same. This scene keeps your drawing even if the library has a picture for it. Shorter words are drawn larger. Saving sends nothing to the AI, and your words are not checked against the sources shown.</p>
    <Actions ready={ready} frozen={frozen} pending={pending} onCancel={() => onChange(null)} />
  </form>;
}

/** Typed words whose paragraph, scene or drawing has changed or gone. They are kept to copy, never saved over newer text. */
export function UnsavedCorrection({ value, pending, onDiscard }: { value: Correction; pending: boolean; onDiscard: () => void }) {
  return <section aria-label="Unsaved correction">
    <h3>Unsaved correction</h3>
    <p>The text of {value.part} {value.index + 1} changed or can no longer be corrected here. Copy your words if you still need them, then open it again.</p>
    <textarea aria-label="Your unsaved words" readOnly value={value.part === "drawing" ? [value.words.title, value.words.subtitle, ...value.words.items.flatMap(item => [item.name, item.text])].filter(Boolean).join("\n") : value.text} />
    <button type="button" className="secondary" disabled={pending} onClick={onDiscard}>Discard my words</button>
  </section>;
}
