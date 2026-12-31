"use client";
import { useEffect, useRef, useState } from "react";
import type { Brand, BrandGuide } from "@veyra/contracts";
import { BrandError, createBrand, readBrands, saveBrand } from "../use-brands";

// The API checks the same limits. Characters are Unicode code points.
const LIMITS = { name: 80, voice: 600, readers: 300, avoidTopics: 300 };
const EXAMPLES = 5;
const EXAMPLE = 1000;
const WORDS = 30;
const WORD = 60;
const FULL = 50;
const TAGS = 10;
const TAG = /^#(?=[\p{N}_]*\p{L})[\p{L}\p{M}\p{N}_]+$/u;
const size = (text: string) => [...text.trim()].length;

type Draft = {
  name: string;
  voice: string;
  readers: string;
  examples: string[];
  words: string;
  tags: string;
  avoidTopics: string;
};
const draftOf = (brand: Brand | null): Draft => ({
  name: brand?.name ?? "",
  voice: brand?.voice ?? "",
  readers: brand?.readers ?? "",
  examples: brand?.examples.length ? brand.examples : [""],
  words: brand?.avoidWords.join("\n") ?? "",
  tags: brand?.hashtags?.join("\n") ?? "",
  avoidTopics: brand?.avoidTopics ?? "",
});
function wordList(text: string): string[] {
  const kept = new Map<string, string>();
  for (const line of text.split("\n")) {
    const word = line.trim();
    const key = word.normalize("NFKC").toLowerCase();
    if (word && !kept.has(key)) kept.set(key, word);
  }
  return [...kept.values()];
}
/** Hashtags split at any space, with a missing # added. */
const tagList = (text: string) =>
  wordList(text.trim().replace(/(^|\s+)#?(?=\S)/g, "\n#"));
function guideOf(draft: Draft): BrandGuide {
  const hashtags = tagList(draft.tags);
  return {
    voice: draft.voice.trim(),
    readers: draft.readers.trim(),
    examples: draft.examples.map((text) => text.trim()).filter(Boolean),
    avoidWords: wordList(draft.words),
    avoidTopics: draft.avoidTopics.trim(),
    ...(hashtags.length ? { hashtags } : {}),
  };
}

/** The first field that cannot be saved, by its id, with what to do about it. */
function problem(draft: Draft, isNew: boolean): [string, string] | null {
  if (isNew && !draft.name.trim()) return ["brand-name", "Give the brand a name."];
  if (size(draft.name) > LIMITS.name) return ["brand-name", "Shorten the name."];
  if (size(draft.voice) > LIMITS.voice) return ["brand-voice", "Shorten the voice."];
  if (size(draft.readers) > LIMITS.readers)
    return ["brand-readers", "Shorten the readers."];
  const long = draft.examples.findIndex((text) => size(text) > EXAMPLE);
  if (long >= 0)
    return ["brand-example-" + long, "Shorten example post " + (long + 1) + "."];
  const words = wordList(draft.words);
  if (words.length > WORDS)
    return ["brand-words", "Keep at most " + WORDS + " words to avoid."];
  const wide = words.find((word) => size(word) > WORD);
  if (wide)
    return [
      "brand-words",
      "Shorten the line that starts with “" + [...wide].slice(0, 20).join("") + "”. Each line holds one word or phrase.",
    ];
  if (size(draft.avoidTopics) > LIMITS.avoidTopics)
    return ["brand-topics", "Shorten the topics to avoid."];
  const tags = tagList(draft.tags);
  if (tags.length > TAGS)
    return ["brand-tags", "Keep at most " + TAGS + " hashtags."];
  const odd = tags.find((tag) => !TAG.test(tag) || size(tag) > WORD);
  if (odd)
    return [
      "brand-tags",
      "“" + [...odd].slice(0, 20).join("") + "” cannot be a hashtag. Use letters, numbers and underscores, with at least one letter.",
    ];
  return null;
}

function Text({
  id,
  label,
  hint,
  value,
  max,
  rows,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  max: number;
  rows: number;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const used = size(value);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p className="info" id={id + "-hint"}>
          {hint}
        </p>
      )}
      <textarea
        id={id}
        rows={rows}
        value={value}
        disabled={disabled}
        aria-invalid={used > max}
        aria-describedby={(hint ? id + "-hint " : "") + id + "-count"}
        onChange={(event) => onChange(event.target.value)}
      />
      <p className="info count-of" id={id + "-count"} data-over={used > max}>
        {used} of {max} characters
      </p>
    </div>
  );
}

export function BrandForm({
  brand,
  total,
  onSaved,
  onCancel,
}: {
  /** Null for a new brand. */
  brand: Brand | null;
  /** How many brands exist, to explain a refused new one. */
  total: number;
  onSaved: (brand: Brand) => void;
  onCancel: () => void;
}) {
  // What the typed text is based on. Loading a newer version replaces both.
  const [base, setBase] = useState(brand);
  const [draft, setDraft] = useState(() => draftOf(brand));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(base));
  const change = (part: Partial<Draft>) => setDraft((seen) => ({ ...seen, ...part }));

  const problemBox = useRef<HTMLDivElement>(null);
  const added = useRef(false);

  useEffect(() => heading.current?.focus(), []);
  // Fields and buttons are disabled while saving, which drops keyboard focus.
  useEffect(() => {
    if (!saving && error !== "" && document.activeElement === document.body)
      problemBox.current?.focus();
  }, [saving, error]);
  useEffect(() => {
    if (added.current)
      document.getElementById("brand-example-" + (draft.examples.length - 1))?.focus();
    added.current = false;
  }, [draft.examples.length]);
  useEffect(() => {
    if (!dirty && !saving) return;
    const protect = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty, saving]);

  async function save() {
    if (saving) return;
    const found = problem(draft, base === null);
    if (found) {
      setError(found[1]);
      document.getElementById(found[0])?.focus();
      return;
    }
    setSaving(true);
    setError("");
    setStale(false);
    try {
      const guide = guideOf(draft);
      onSaved(
        base === null
          ? await createBrand({ name: draft.name.trim(), ...guide })
          : await saveBrand(base.id, { revision: base.revision, ...guide }),
      );
    } catch (cause) {
      const status = cause instanceof BrandError ? cause.status : 0;
      if (status === 409 && base) setStale(true);
      setError(
        status === 409
          ? base
            ? "This brand was changed in another window. Your text is still here."
            : total >= FULL
              ? "There are already " + FULL + " brands. Delete one first."
              : "A brand with this name already exists. Choose another name."
          : status === 404 && base
            ? "This brand was deleted. Copy any text you want to keep."
            : "The brand was not saved. Your text is still here. Try again.",
      );
    } finally {
      setSaving(false);
    }
  }
  async function loadNewer() {
    if (!base || !window.confirm("Replace your text with the newer version?")) return;
    setSaving(true);
    try {
      const newer = (await readBrands()).find(({ id }) => id === base.id);
      if (!newer) {
        setError("This brand was deleted. Copy any text you want to keep.");
        setStale(false);
        return;
      }
      setBase(newer);
      setDraft(draftOf(newer));
      setError("");
      setStale(false);
      heading.current?.focus();
    } catch {
      setError("The newer version could not be loaded. Your text is still here.");
    } finally {
      setSaving(false);
    }
  }

  const words = wordList(draft.words).length;
  const tags = tagList(draft.tags).length;
  return (
    <form
      className="brand-form panel"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 ref={heading} tabIndex={-1}>
        {base ? "Edit " + base.name : "New brand"}
      </h2>
      {base === null ? (
        <div className="field">
          <label htmlFor="brand-name">Name</label>
          <p className="info" id="brand-name-hint">
            Use the same name as in Social studio. It cannot be changed later.
          </p>
          <input
            id="brand-name"
            value={draft.name}
            disabled={saving}
            aria-describedby="brand-name-hint brand-name-count"
            aria-invalid={size(draft.name) > LIMITS.name}
            onChange={(event) => change({ name: event.target.value })}
          />
          <p className="info count-of" id="brand-name-count" data-over={size(draft.name) > LIMITS.name}>
            {size(draft.name)} of {LIMITS.name} characters
          </p>
        </div>
      ) : null}
      <Text id="brand-voice" label="Voice" hint="How the brand sounds, such as calm, plain and a little dry."
        value={draft.voice} max={LIMITS.voice} rows={4} disabled={saving} onChange={(voice) => change({ voice })} />
      <Text id="brand-readers" label="Readers" hint="Who you write for and what they already know."
        value={draft.readers} max={LIMITS.readers} rows={3} disabled={saving} onChange={(readers) => change({ readers })} />
      <fieldset className="brand-examples">
        <legend>Example posts</legend>
        <p className="info">
          They show style only. Facts still come from your sources, so check that no detail slips from an example into a draft.
        </p>
        {draft.examples.map((text, index) => (
          <div key={index}>
            <Text id={"brand-example-" + index} label={"Example post " + (index + 1)} value={text} max={EXAMPLE} rows={4} disabled={saving}
              onChange={(next) => change({ examples: draft.examples.map((old, i) => (i === index ? next : old)) })} />
            {draft.examples.length > 1 && (
              <button type="button" className="secondary" disabled={saving}
                onClick={() => {
                  change({ examples: draft.examples.filter((_, i) => i !== index) });
                  document.getElementById("brand-example-" + Math.max(0, index - 1))?.focus();
                }}>
                Remove example post {index + 1}
              </button>
            )}
          </div>
        ))}
        {draft.examples.length < EXAMPLES && (
          <button type="button" className="secondary" disabled={saving}
            onClick={() => {
              added.current = true;
              change({ examples: [...draft.examples, ""] });
            }}>
            Add an example post
          </button>
        )}
      </fieldset>
      <div className="field">
        <label htmlFor="brand-words">Words to avoid</label>
        <p className="info" id="brand-words-hint">
          One word or phrase per line. The review lists any that a draft still uses.
        </p>
        <textarea id="brand-words" rows={4} value={draft.words} disabled={saving} aria-invalid={words > WORDS}
          aria-describedby="brand-words-hint brand-words-count" onChange={(event) => change({ words: event.target.value })} />
        <p className="info count-of" id="brand-words-count" data-over={words > WORDS}>
          {words} of {WORDS} words
        </p>
      </div>
      <Text id="brand-topics" label="Topics to avoid" hint="The AI is asked to leave these out. Veyra cannot check them for you."
        value={draft.avoidTopics} max={LIMITS.avoidTopics} rows={3} disabled={saving} onChange={(avoidTopics) => change({ avoidTopics })} />
      <div className="field">
        <label htmlFor="brand-tags">Hashtags</label>
        <p className="info" id="brand-tags-hint">
          Used for social post versions, not for drafts. One per line.
        </p>
        <textarea id="brand-tags" rows={3} value={draft.tags} disabled={saving} aria-invalid={tags > TAGS}
          aria-describedby="brand-tags-hint brand-tags-count" onChange={(event) => change({ tags: event.target.value })} />
        <p className="info count-of" id="brand-tags-count" data-over={tags > TAGS}>
          {tags} of {TAGS} hashtags
        </p>
      </div>
      {error !== "" && (
        <div className="alert" role="alert" ref={problemBox} tabIndex={-1}>
          <p>{error}</p>
          {stale && (
            <button type="button" className="secondary" disabled={saving} onClick={() => void loadNewer()}>
              Load the newer version
            </button>
          )}
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="secondary" disabled={saving}
          onClick={() => {
            if (!dirty || window.confirm("Discard unsaved changes?")) onCancel();
          }}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={saving}>
          {saving ? "Saving…" : "Save brand"}
        </button>
      </div>
    </form>
  );
}
