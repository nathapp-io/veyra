"use client";

import { useEffect, useRef, useState } from "react";
import type { AiOptions, AiPair, AiSuggestionInput } from "@veyra/contracts";

type SuggestionPanelProps = { kind: AiSuggestionInput["kind"]; disabled: boolean; onApply: (text: string) => void };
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

export function SuggestionPanel({ kind, disabled, onApply: _onApply }: SuggestionPanelProps) {
  const [open, setOpen] = useState(false);
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [pairs, setPairs] = useState<AiPair[]>([]);
  const [provider, setProvider] = useState("");
  const [modelId, setModelId] = useState("");
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<AiSuggestionInput | null>(null);
  const session = useRef(0);
  const queryLength = Array.from(query).length;
  const queryValid = queryLength >= 1 && queryLength <= 1000 && query.trim() !== "";
  const pairValid = pairs.some((pair) => pair.provider === provider && pair.modelId === modelId);
  useEffect(() => () => { session.current += 1; }, []);

  async function openPanel() {
    setOpen(true);
    const token = ++session.current;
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
    setOpen(false); setLoadState("idle"); setPairs([]); setProvider(""); setModelId(""); setQuery(""); setPreview(null);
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
      {preview !== null && <><div className="suggestion-preview" data-testid="suggestion-preview"><p>Provider: {preview.provider}</p><p>Model: {preview.modelId}</p><div><span>Prompt</span><p data-testid="suggestion-prompt">{preview.prompt}</p></div></div><p className="ai-charge-warning">This request may incur provider charges.</p><div className="dialog-actions"><button type="button" className="secondary" onClick={() => setPreview(null)}>Cancel preview</button></div></>}
    </div>}</section>;
}
