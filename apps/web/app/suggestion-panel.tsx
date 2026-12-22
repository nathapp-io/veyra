"use client";

import { useEffect, useRef, useState } from "react";
import type { AiOptions, AiPair, AiSuggestionInput } from "@veyra/contracts";

type SuggestionPanelProps = { kind: AiSuggestionInput["kind"]; disabled: boolean; applyDisabled?: boolean; onApply: (text: string) => void };
type LoadState = "idle" | "loading" | "ready" | "error";
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]*(?![\s\S])/;
function isPair(value: unknown): value is AiPair {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const pair = value as Record<string, unknown>;
  return Object.keys(pair).length === 2 && Object.hasOwn(pair, "provider") && Object.hasOwn(pair, "modelId") &&
    typeof pair.provider === "string" && IDENTIFIER.test(pair.provider) && typeof pair.modelId === "string" && IDENTIFIER.test(pair.modelId);
}
function parseOptions(value: unknown): AiOptions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw Error("Invalid options");
  const envelope = value as Record<string, unknown>;
  if (envelope.ret !== 0 || typeof envelope.data !== "object" || envelope.data === null || Array.isArray(envelope.data)) throw Error("Invalid options");
  const data = envelope.data as Record<string, unknown>;
  if (data.prompt !== "Reply with OK" || !Array.isArray(data.pairs) || !data.pairs.every(isPair)) throw Error("Invalid options");
  return { prompt: "Reply with OK", pairs: data.pairs };
}
const promptFor = (kind: AiSuggestionInput["kind"], query: string) => `Suggest ${kind} ideas as a JSON array of strings. Input: ${query}`;

function validSuggestionText(value: unknown, maximum: number): value is string {
  if (typeof value !== "string" || value.includes("\0") || /[\r\n]/.test(value)) return false;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  const trimmed = value.trim();
  return trimmed !== "" && Array.from(trimmed).length <= maximum;
}

function parseSuggestions(value: unknown, kind: AiSuggestionInput["kind"]): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw Error("Invalid suggestions");
  const envelope = value as Record<string, unknown>;
  if (envelope.ret !== 0 || typeof envelope.data !== "object" || envelope.data === null || Array.isArray(envelope.data)) throw Error("Invalid suggestions");
  const data = envelope.data as Record<string, unknown>;
  if (!Array.isArray(data.items) || data.items.length < 1 || data.items.length > 3) throw Error("Invalid suggestions");
  const maximum = kind === "topic" ? 160 : 1000;
  if (!data.items.every((item) => validSuggestionText(item, maximum))) throw Error("Invalid suggestions");
  return data.items.map((item) => (item as string).trim());
}

export function SuggestionPanel({ kind, disabled, applyDisabled = false, onApply }: SuggestionPanelProps) {
  const [open, setOpen] = useState(false);
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [pairs, setPairs] = useState<AiPair[]>([]);
  const [provider, setProvider] = useState("");
  const [modelId, setModelId] = useState("");
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<AiSuggestionInput | null>(null);
  const [items, setItems] = useState<string[]>([]);
  const [review, setReview] = useState<string | null>(null);
  const [sendState, setSendState] = useState<"idle" | "pending" | "error">("idle");
  const session = useRef(0);
  const sending = useRef(false);
  const queryLength = Array.from(query).length;
  const queryValid = queryLength >= 1 && queryLength <= 1000 && query.trim() !== "";
  const pairValid = pairs.some((pair) => pair.provider === provider && pair.modelId === modelId);
  useEffect(() => () => { session.current += 1; }, []);

  async function openPanel() {
    setOpen(true);
    const token = ++session.current;
    sending.current = false;
    setItems([]); setReview(null); setSendState("idle");
    setLoadState("loading"); setPairs([]); setProvider(""); setModelId(""); setQuery(""); setPreview(null);
    try {
      const response = await fetch("/api/ai/options");
      if (!response.ok) throw Error("Options request failed");
      const options = parseOptions(await response.json());
      if (session.current !== token) return;
      if (options.pairs.length === 0) { setLoadState("error"); return; }
      setPairs(options.pairs); setLoadState("ready");
    } catch {
      if (session.current === token) setLoadState("error");
    }
  }
  function closePanel() {
    session.current += 1;
    sending.current = false;
    setOpen(false); setLoadState("idle"); setPairs([]); setProvider(""); setModelId(""); setQuery(""); setPreview(null);
    setItems([]); setReview(null); setSendState("idle");
  }
  async function send() {
    const input = preview;
    if (input === null || sending.current || disabled) return;
    sending.current = true;
    const token = session.current;
    setSendState("pending"); setItems([]); setReview(null);
    try {
      const response = await fetch("/api/ai/suggest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      if (!response.ok) throw Error("Suggestion request failed");
      const result: unknown = await response.json();
      const suggestions = parseSuggestions(result, input.kind);
      if (session.current !== token) return;
      setItems(suggestions); setPreview(null); setSendState("idle");
    } catch {
      if (session.current !== token) return;
      setItems([]); setReview(null); setPreview(null); setSendState("error");
    } finally {
      if (session.current === token) sending.current = false;
    }
  }
  function freezePreview() {
    if (!pairValid || !queryValid || disabled) return;
    setPreview({ provider, modelId, kind, query, prompt: promptFor(kind, query) });
  }
  return <section className="suggestion-panel" aria-label="Explore ideas">
    {!open ? <button type="button" className="secondary" disabled={disabled} onClick={() => void openPanel()}>Explore ideas</button> : <div className="suggestion-content">
      <div className="suggestion-heading"><h3>Explore ideas</h3><button type="button" className="secondary" onClick={closePanel}>Dismiss</button></div>
      {loadState === "loading" && <p role="status">Loading configured models…</p>}
      {loadState === "error" && <p role="alert">Suggestions unavailable. Manual topic creation is still available.</p>}
      {loadState === "ready" && preview === null && <>
        <label className="field">Provider<select aria-label="Suggestion provider" value={provider} disabled={disabled} onChange={(event) => { setProvider(event.target.value); setModelId(""); }}>
          <option value="">Select provider</option>{[...new Set(pairs.map((pair) => pair.provider))].map((value) => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <label className="field">Model<select aria-label="Suggestion model" value={modelId} disabled={disabled || provider === ""} onChange={(event) => setModelId(event.target.value)}>
          <option value="">Select model</option>{pairs.filter((pair) => pair.provider === provider).map((pair, index) => <option key={`${pair.modelId}-${index}`} value={pair.modelId}>{pair.modelId}</option>)}
        </select></label>
        <label className="field">Query<textarea aria-label="Suggestion query" value={query} disabled={disabled} onChange={(event) => setQuery(event.target.value)} /><small>{queryLength}/1000 code points</small></label>
        <div className="dialog-actions"><button type="button" className="primary" disabled={disabled || !pairValid || !queryValid} onClick={freezePreview}>Preview request</button></div>
      </>}
      {preview !== null && <><div className="suggestion-preview" data-testid="suggestion-preview"><p>Provider: {preview.provider}</p><p>Model: {preview.modelId}</p><div><span>Prompt</span><p data-testid="suggestion-prompt">{preview.prompt}</p></div></div><p className="ai-charge-warning">This request may incur provider charges.</p>{sendState === "pending" && <p role="status">Sending suggestions…</p>}<div className="dialog-actions"><button type="button" className="secondary" disabled={sendState === "pending"} onClick={() => setPreview(null)}>Cancel preview</button><button type="button" className="primary" disabled={disabled || sendState === "pending"} onClick={() => void send()}>Send</button></div></>}
      {sendState === "error" && <p role="alert">Suggestions unavailable</p>}
      {items.length > 0 && <><h4>Unverified</h4><ul aria-label="Unverified suggestions">{items.map((item, index) => <li key={`${index}-${item}`}><span>{item}</span><button type="button" className="secondary" disabled={disabled || sendState === "pending"} aria-label={`Review ${item}`} onClick={() => setReview(item)}>Review</button></li>)}</ul></>}
      {review !== null && <div className="suggestion-review"><label className="field">Review suggestion<textarea aria-label="Review suggestion" value={review} onChange={(event) => setReview(event.target.value)} /></label><div className="dialog-actions"><button type="button" className="secondary" onClick={() => setReview(null)}>Discard</button><button type="button" className="primary" disabled={disabled || applyDisabled || !validSuggestionText(review, kind === "topic" ? 160 : 1000)} onClick={() => { if (!disabled && !applyDisabled && validSuggestionText(review, kind === "topic" ? 160 : 1000)) { onApply(review.trim()); setReview(null); } }}>Use idea</button></div></div>}
    </div>}</section>;
}
