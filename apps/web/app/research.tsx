import { useEffect, useMemo, useState, useRef } from "react";
import { SuggestionPanel } from "./suggestion-panel";
import type {
  Research,
  Claim,
  ClaimInput,
  ClaimUpdate,
  ResearchSource,
  SourceInput,
  Result,
} from "@veyra/contracts";

const groups = {
  open: "Open",
  disputed: "Disputed",
  verified: "Verified",
} as const;
const statuses = Object.keys(groups) as Claim["status"][];

async function request<T>(
  path: string,
  method: string,
  input?: SourceInput | ClaimInput | ClaimUpdate,
): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: input ? { "Content-Type": "application/json" } : undefined,
    body: JSON.stringify(input),
    cache: "no-store",
  });
  if (!response.ok) throw Error("Research unavailable");
  const result: Result<T> = await response.json();
  if (result.ret !== 0 || !result.data)
    throw Error("Invalid research response");
  return result.data;
}

export interface ResearchDraft {
  kind: SourceInput["kind"];
  value:string;
  selected:string;
  text:string;
}
export function ResearchPanel({
  draft,onDraft,
  topicId,
  onBack, onPrepare,
  backLabel = "Back to topic",
}: {
  draft?:ResearchDraft; onDraft:(draft:ResearchDraft)=>void;
  topicId: string;
  onBack: () => void;
  onPrepare?: () => void;
  backLabel?: string;
}) {
  const base = "/api/topics/" + encodeURIComponent(topicId);
  const [research, setResearch] = useState<Research | null>(null);
  const [kind, setKind] = useState<SourceInput["kind"]>(draft?.kind ?? "url");
  const [value, setValue] = useState(draft?.value ?? "");
  const [selected, setSelected] = useState(draft?.selected ?? "");
  const [text, setText] = useState(draft?.text ?? "");
  useEffect(()=>{
    onDraft({kind,value,selected,text});
  },[kind,value,selected,text,onDraft]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const statusFocus = useRef<string | null>(null);
  const sources = research?.sources;
  const citationById = useMemo(
    () => new Map(sources?.map((source) => [source.id, source.value])),
    [sources],
  );

  // Moving a claim between groups replaces the original control.
  useEffect(() => {
    if (busy || !statusFocus.current) return;
    const target = document.getElementById(statusFocus.current);
    statusFocus.current = null;
    if (document.activeElement === document.body) target?.focus();
  }, [busy, research, error]);

  const sourceId = selected || research?.sources[0]?.id || "";
  const max = kind === "url" ? 2048 : 1000;

  function applyCitation(suggestion: string) {
    if (pending.current || kind !== "citation" || value.trim() !== "") return;
    setValue(suggestion);
  }

  function applyClaim(suggestion: string) {
    if (pending.current || !sourceId || text.trim() !== "") return;
    setText(suggestion);
  }

  async function perform(action: () => Promise<void>, failure: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch {
      setError(failure);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function load() {
    return perform(async () => {
      setResearch(await request<Research>(base + "/research", "GET"));
    }, "Could not load research.");
  }
  useEffect(() => {
    void load();
  }, [base]);

  function save(action: () => Promise<void>) {
    return perform(
      action,
      "Could not confirm the change. Check your entry or reload before trying again.",
    );
  }

  return (
    <section className="research" aria-label="Topic research" aria-busy={busy}>
      <button className="secondary" type="button" onClick={onBack}>
        {backLabel}
      </button>
      {onPrepare && research?.claims.some(c=>c.status==="verified") &&
        <button type="button" className="primary" disabled={busy} onClick={onPrepare}>Prepare brief →</button>}
      {error && (
        <div role="alert">
          {error}{" "}
          <button className="secondary" onClick={load}>
            {research ? "Reload research" : "Retry"}
          </button>
        </div>
      )}
      {!research && busy && <p role="status">Loading research…</p>}
      {research && (
        <>
          <div className="evidence-forms">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save(async () => {
                  const input: SourceInput = { kind, value: value.trim() };
                  const source = await request<ResearchSource>(
                    base + "/sources",
                    "POST",
                    input,
                  );
                  setResearch({
                    ...research,
                    sources: [...research.sources, source],
                  });
                  if (!text.trim()) setSelected(source.id);
                  setValue("");
                });
              }}
            >
              <h3>Sources</h3>
              <label className="field">
                Source type
                <select
                  disabled={busy}
                  value={kind}
                  onChange={(e) =>
                    setKind(e.target.value === "url" ? "url" : "citation")
                  }
                >
                  <option value="url">URL</option>
                  <option value="citation">Manual citation</option>
                </select>
              </label>
              <label className="field">
                {kind === "url" ? "Source URL" : "Citation"}
                <textarea
                  rows={3}
                  disabled={busy}
                  value={value}
                  placeholder={
                    kind === "url"
                      ? "https://example.org/article"
                      : "Author, title, date or notes"
                  }
                  onChange={(e) => setValue(e.target.value)}
                />
              </label>
              {Array.from(value).length > max && (
                <p role="alert">Use up to {max} characters.</p>
              )}
              <button
                className="primary"
                disabled={
                  busy || !value.trim() || Array.from(value).length > max
                }
              >
                Add source
              </button>
            </form>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!sourceId) return;
                void save(async () => {
                  const input: ClaimInput = { sourceId, text: text.trim() };
                  const claim = await request<Claim>(
                    base + "/claims",
                    "POST",
                    input,
                  );
                  setResearch({
                    ...research,
                    claims: [...research.claims, claim],
                  });
                  setText("");
                });
              }}
            >
              <h3>New claim</h3>
              {sourceId ? (
                <label className="field">
                  Evidence source
                  <select
                    disabled={busy}
                    value={sourceId}
                    onChange={(e) => setSelected(e.target.value)}
                  >
                    {research.sources.map((s, i) => (
                      <option key={s.id} value={s.id}>
                        {i + 1}. {s.value}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="info">Add a source before recording a claim.</p>
              )}
              <label className="field">
                Claim text
                <textarea
                  rows={3}
                  disabled={busy || !sourceId}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </label>
              {Array.from(text).length > 1000 && (
                <p role="alert">Use up to 1000 characters.</p>
              )}
              <button
                className="primary"
                disabled={
                  busy ||
                  !sourceId ||
                  !text.trim() ||
                  Array.from(text).length > 1000
                }
              >
                Add claim
              </button>
            </form>
          </div>
          {kind === "citation" && (
            <SuggestionPanel
              key={`${topicId}:source:citation`}
              kind="source"
              disabled={busy}
              applyDisabled={value.trim() !== ""}
              onApply={applyCitation}
            />
          )}
          {sourceId && (
            <SuggestionPanel
              key={`${topicId}:claim:${sourceId}`}
              kind="claim"
              disabled={busy}
              applyDisabled={text.trim() !== ""}
              onApply={applyClaim}
            />
          )}
          {research.sources.length > 0 && (
            <ol aria-label="Saved sources">
              {research.sources.map((s) => (
                <li key={s.id}>{s.value}</li>
              ))}
            </ol>
          )}
          {statuses.map((status) => {
            const rows = research.claims.filter((row) => row.status === status);
            return (
              <section aria-label={groups[status]} key={status}>
                <h3>
                  {groups[status]} · {rows.length}
                </h3>
                {rows.map((row) => (
                  <article key={row.id}>
                    <div>
                      <p>{row.text}</p>
                      <p className="info">{citationById.get(row.sourceId)}</p>
                    </div>
                    <select
                      id={"claim-status-" + row.id}
                      aria-label={"Status for " + row.text}
                      value={row.status}
                      disabled={busy}
                      onChange={(e) => {
                        if (document.activeElement === e.currentTarget) {
                          statusFocus.current = e.currentTarget.id;
                        }
                        const input: ClaimUpdate = {
                          status: e.target.value as Claim["status"],
                        };
                        void save(async () => {
                          const saved = await request<Claim>(
                            base + "/claims/" + row.id,
                            "PATCH",
                            input,
                          );
                          setResearch({
                            ...research,
                            claims: research.claims.map((c) =>
                              c.id === saved.id ? saved : c,
                            ),
                          });
                        });
                      }}
                    >
                      {statuses.map((key) => (
                        <option value={key} key={key}>
                          {groups[key]}
                        </option>
                      ))}
                    </select>
                  </article>
                ))}
              </section>
            );
          })}
        </>
      )}
    </section>
  );
}
