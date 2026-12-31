"use client";

import { useEffect, useRef, useState } from "react";
import type { AiOptions, AiPair, AiTestInput, AiTestResult } from "@veyra/contracts";

const AI_PROMPT = "Reply with OK" as const;
const AI_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]*(?![\s\S])/;
const AI_CONNECTED = "Connected" as const;
const AI_FAILED = "Connection test failed" as const;

function isAiPair(value: unknown): value is AiPair {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const pair = value as Record<string, unknown>;
  return Object.keys(pair).length === 2 &&
    Object.hasOwn(pair, "provider") && Object.hasOwn(pair, "modelId") &&
    typeof pair.provider === "string" && AI_IDENTIFIER.test(pair.provider) &&
    typeof pair.modelId === "string" && AI_IDENTIFIER.test(pair.modelId);
}

function parseAiOptions(value: unknown): AiOptions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw Error("Invalid options");
  const envelope = value as Record<string, unknown>;
  if (envelope.ret !== 0 || typeof envelope.data !== "object" || envelope.data === null || Array.isArray(envelope.data)) throw Error("Invalid options");
  const data = envelope.data as Record<string, unknown>;
  if (data.prompt !== AI_PROMPT || !Array.isArray(data.pairs) || !data.pairs.every(isAiPair)) throw Error("Invalid options");
  return { prompt: AI_PROMPT, pairs: data.pairs };
}

/**
 * Only a successful envelope whose `data.connected` is exactly true reports a
 * permitted connection, so any other response is an ordinary failure.
 */
function isAiTestResult(value: unknown): value is AiTestResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const envelope = value as Record<string, unknown>;
  if (envelope.ret !== 0) return false;
  if (typeof envelope.data !== "object" || envelope.data === null || Array.isArray(envelope.data)) return false;
  return (envelope.data as Record<string, unknown>).connected === true;
}

export function AiDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [options, setOptions] = useState<AiOptions | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [provider, setProvider] = useState("");
  const [modelId, setModelId] = useState("");
  const [preview, setPreview] = useState<AiTestInput | null>(null);
  const [sent, setSent] = useState<"idle" | "pending" | "connected" | "failed">("idle");
  // Each mounted dialog is its own session: dismissal ends it, so a settlement
  // that arrives afterwards belongs to a dialog nobody is looking at.
  const session = useRef(true);
  // Two activations in the same tick both render the pre-click state, so the
  // disabled control cannot stop the second dispatch: only a ref set inside
  // the handler does. It lives in this session, so dismissal drops it.
  const sending = useRef(false);
  // Each options read has its own token, so a settled earlier read can never
  // overwrite the choices a later Recheck delivered.
  const reading = useRef(0);

  useEffect(() => {
    session.current = true;
    return () => { session.current = false; };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    void loadOptions();
  }, []);

  /** Read the options again; Recheck uses it, so the dialog stays open. */
  async function loadOptions() {
    const token = (reading.current += 1);
    const current = () => session.current && reading.current === token;
    setLoadState("loading");
    try {
      const response = await fetch("/api/ai/options");
      if (!current()) return;
      if (!response.ok) throw Error("Options request failed");
      const parsed = parseAiOptions(await response.json());
      if (!current()) return;
      setOptions(parsed);
      setProvider("");
      setModelId("");
      setSent("idle");
      setLoadState("ready");
    } catch {
      if (current()) setLoadState("error");
    }
  }

  /**
   * Send the preview the creator confirmed. Only a fresh preview can be sent,
   * so a failure consumes it and leaves the creator to preview again.
   */
  async function sendTest() {
    const input = preview;
    if (input === null || sending.current) return;
    sending.current = true;
    setSent("pending");
    try {
      const response = await fetch("/api/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: input.provider,
          modelId: input.modelId,
          prompt: input.prompt,
        }),
      });
      if (!response.ok) throw Error("Test request failed");
      const result: unknown = await response.json();
      if (!isAiTestResult(result)) throw Error("Test request failed");
      if (!session.current) return;
      setPreview(null);
      setSent("connected");
    } catch {
      // The response text is never shown: only these two generic outcomes are.
      if (!session.current) return;
      setPreview(null);
      setSent("failed");
    } finally {
      // A dismissed session's guard is dropped with it, never shared with a
      // reopened dialog.
      if (session.current) sending.current = false;
    }
  }

  const providers = options === null ? [] : [...new Set(options.pairs.map((pair) => pair.provider))];
  const models = options?.pairs.filter((pair) => pair.provider === provider).map((pair) => pair.modelId) ?? [];
  const pending = sent === "pending";

  return (
    <dialog ref={dialogRef} className="dialog ai-dialog" aria-labelledby="ai-heading"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClose={onClose}>
      <div className="ai-content">
        <div className="detail-heading"><h2 id="ai-heading">Nax-AI</h2>
          <button type="button" className="secondary" aria-label="Close Nax-AI" onClick={onClose}>Close</button>
        </div>
        {loadState === "loading" && <p role="status">Loading providers…</p>}
        {loadState === "error" && <p role="alert">Cannot load providers</p>}
        {loadState === "ready" && options?.pairs.length === 0 && (
          <>
            <h3>Connect an AI model</h3>
            <p>Set VEYRA_AI_PAIRS and the provider credentials on the API host. Never enter secrets in the browser.</p>
            <ul>
              <li>Generate draft</li>
              <li>Idea and citation suggestions</li>
              <li>Writing assistance</li>
            </ul>
            <p>Every step can still be done by hand.</p>
          </>
        )}
        {(loadState === "error" || (loadState === "ready" && options?.pairs.length === 0)) && (
          <div className="dialog-actions">
            <button type="button" className="secondary" onClick={() => { void loadOptions(); }}>Recheck</button>
          </div>
        )}
        {sent === "connected" && <p role="status">{AI_CONNECTED}</p>}
        {sent === "failed" && <p role="alert">{AI_FAILED}</p>}
        {loadState === "ready" && options !== null && options.pairs.length > 0 && preview === null && sent !== "connected" && (
          <>
            <div className="field"><label htmlFor="ai-provider">Provider</label>
              <select id="ai-provider" value={provider} onChange={(event) => { setProvider(event.target.value); setModelId(""); }}>
                <option value="">Select a provider</option>{providers.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </div>
            <div className="field"><label htmlFor="ai-model">Model</label>
              <select id="ai-model" value={modelId} disabled={provider === ""} onChange={(event) => setModelId(event.target.value)}>
                <option value="">Select a model</option>{models.map((value, index) => <option key={`${value}-${index}`} value={value}>{value}</option>)}
              </select>
            </div>
            <div className="dialog-actions"><button type="button" className="primary" disabled={provider === "" || modelId === ""}
              onClick={() => { setSent("idle"); setPreview({ provider, modelId, prompt: options.prompt }); }}>Preview request</button></div>
          </>
        )}
        {preview !== null && <>
          <div className="ai-preview" data-testid="ai-preview">
            <div className="field"><span>Provider</span><p>{preview.provider}</p></div>
            <div className="field"><span>Model</span><p>{preview.modelId}</p></div>
            <div className="field"><span>Prompt</span><p>{preview.prompt}</p></div>
          </div>
          <p className="ai-charge-warning">This request may incur provider charges.</p>
          {pending && <p role="status">Testing connection…</p>}
          <div className="dialog-actions">
            <button type="button" className="secondary" disabled={pending}
              onClick={() => { setSent("idle"); setPreview(null); }}>Cancel</button>
            <button type="button" className="primary" disabled={pending}
              onClick={() => { void sendTest(); }}>Send test</button>
          </div>
        </>}
      </div>
    </dialog>
  );
}
