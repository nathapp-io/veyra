import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BriefEvidence, BriefView, Result } from "@veyra/contracts";

type BriefPhase = "loading" | "ready" | "error" | "missing";

/**
 * Shows one topic's live evidence preview, author-written direction and
 * read-only snapshot history. The direction draft is owned by Studio so it
 * survives switching to Research and back. Inspecting an older snapshot never
 * replaces the live preview.
 */
export function BriefPanel({
  topicId,
  direction,
  onDirectionChange,
  onCheckSources,
  onBackToTopics,
}: {
  topicId: string;
  direction: string;
  onDirectionChange: (value: string) => void;
  onCheckSources: () => void;
  onBackToTopics: () => void;
}) {
  const [view, setView] = useState<BriefView | null>(null);
  const [phase, setPhase] = useState<BriefPhase>("loading");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [inspected, setInspected] = useState<string | null>(null);
  const requestRef = useRef(0);
  const aliveRef = useRef(true);
  const viewRef = useRef<BriefView | null>(null);
  const historyRef = useRef<HTMLOListElement>(null);
  const focusVersionRef = useRef<number | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // Closing the inspected snapshot removes the focused button, so return
  // keyboard focus to the matching history control.
  useEffect(() => {
    if (inspected !== null || focusVersionRef.current === null) return;
    const version = focusVersionRef.current;
    focusVersionRef.current = null;
    historyRef.current
      ?.querySelector<HTMLButtonElement>(`li[data-version="${version}"] button`)
      ?.focus();
  }, [inspected]);

  const load = useCallback(async () => {
    const token = ++requestRef.current;
    setPending(true);
    setError("");
    if (viewRef.current === null) setPhase("loading");
    try {
      const response = await fetch(
        `/api/topics/${encodeURIComponent(topicId)}/brief`,
        { cache: "no-store" },
      );
      // A response belongs to the request that started it and to this panel
      // session; a later request or a closed topic supersedes it.
      if (!aliveRef.current || requestRef.current !== token) return;
      if (response.status === 404) {
        viewRef.current = null;
        setView(null);
        setInspected(null);
        setPhase("missing");
        return;
      }
      if (!response.ok) throw Error("Brief unavailable");
      const body: Result<BriefView> = await response.json();
      if (body.ret !== 0 || !body.data) throw Error("Invalid brief response");
      if (!aliveRef.current || requestRef.current !== token) return;
      viewRef.current = body.data;
      setView(body.data);
      setPhase("ready");
    } catch {
      if (!aliveRef.current || requestRef.current !== token) return;
      if (viewRef.current === null) {
        setPhase("error");
        setError("Could not load the brief. Check the API and try again.");
      } else {
        setError(
          "Could not refresh the brief. The confirmed preview is still shown.",
        );
      }
    } finally {
      if (aliveRef.current && requestRef.current === token) setPending(false);
    }
  }, [topicId]);

  useEffect(() => {
    void load();
  }, [load]);

  const orderedHistory = useMemo(
    () =>
      [...(view?.history ?? [])].sort(
        (left, right) => right.snapshot.version - left.snapshot.version,
      ),
    [view],
  );
  const latest = orderedHistory[0];
  const selected =
    inspected === null
      ? null
      : (orderedHistory.find((entry) => entry.snapshot.id === inspected) ??
        null);
  const verified = view?.verified ?? [];

  return (
    <section className="brief" aria-label="Topic brief" aria-busy={pending}>
      {phase === "loading" && view === null && (
        <p role="status">Loading brief…</p>
      )}
      {phase === "error" && view === null && (
        <div className="alert panel" role="alert" data-role="brief-error">
          <p>{error}</p>
          <button
            type="button"
            className="secondary"
            onClick={() => void load()}
            disabled={pending}
          >
            Retry
          </button>
        </div>
      )}
      {phase === "missing" && (
        <div className="alert panel" role="alert" data-role="brief-unavailable">
          <p>
            This topic&rsquo;s brief is unavailable. Return to the topic list to
            choose another topic.
          </p>
          <button type="button" className="secondary" onClick={onBackToTopics}>
            Back to topics
          </button>
        </div>
      )}
      {view !== null && (
        <>
          <div className="brief-toolbar">
            <p className="eyebrow" data-role="brief-label">
              {latest ? `Snapshot ${latest.snapshot.version}` : "Draft"}
            </p>
            <button
              type="button"
              className="secondary"
              onClick={() => void load()}
              disabled={pending}
            >
              Reload brief
            </button>
          </div>
          {error !== "" && (
            <div className="alert panel" role="alert" data-role="brief-alert">
              <p>{error}</p>
              <button
                type="button"
                className="secondary"
                onClick={() => void load()}
                disabled={pending}
              >
                Reload
              </button>
            </div>
          )}
          <div className="brief-panels">
            <section className="brief-panel" aria-label="Evidence preview">
              <div className="brief-heading">
                <h3>Evidence brief</h3>
                <span className="info">Editable preview</span>
              </div>
              <label className="field">
                Direction
                <textarea
                  rows={4}
                  value={direction}
                  placeholder="What should the draft argue?"
                  onChange={(event) => onDirectionChange(event.target.value)}
                />
              </label>
              <section aria-label="Verified material">
                <h3>Verified material</h3>
                {verified.length === 0 ? (
                  <p className="info" data-role="brief-guidance">
                    No verified claims yet. Verify a claim in Research, then
                    check sources again.
                  </p>
                ) : (
                  <ul className="brief-evidence" data-role="brief-verified">
                    {verified.map((item) => (
                      <EvidenceRow key={item.claimId} evidence={item} />
                    ))}
                  </ul>
                )}
                <p className="info brief-counts" data-role="brief-counts">
                  <span data-role="open-count">{view.openCount}</span> open
                  {" · "}
                  <span data-role="disputed-count">{view.disputedCount}</span>{" "}
                  disputed claims excluded
                </p>
                <button
                  type="button"
                  className="secondary"
                  onClick={onCheckSources}
                >
                  Check sources
                </button>
              </section>
            </section>
            <section className="brief-panel" aria-label="Snapshot history">
              <h3>Snapshot history</h3>
              {orderedHistory.length === 0 ? (
                <p className="info">No frozen snapshots yet.</p>
              ) : (
                <ol
                  ref={historyRef}
                  className="brief-history"
                  data-role="brief-history"
                >
                  {orderedHistory.map((entry) => (
                    <li
                      key={entry.snapshot.id}
                      data-snapshot-id={entry.snapshot.id}
                      data-version={entry.snapshot.version}
                    >
                      <div className="brief-heading">
                        <h4>Snapshot {entry.snapshot.version}</h4>
                        {entry.needsReview && (
                          <span className="badge" data-role="needs-review">
                            Needs review
                          </span>
                        )}
                      </div>
                      <p className="info">
                        {entry.snapshot.evidence.length} verified{" "}
                        {entry.snapshot.evidence.length === 1
                          ? "claim"
                          : "claims"}
                      </p>
                      <button
                        type="button"
                        className="secondary"
                        aria-pressed={inspected === entry.snapshot.id}
                        onClick={() => setInspected(entry.snapshot.id)}
                      >
                        Open snapshot {entry.snapshot.version}
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
          {selected !== null && (
            <section
              className="brief-panel brief-snapshot"
              aria-label={`Snapshot ${selected.snapshot.version} details`}
              data-role="snapshot-detail"
            >
              <div className="brief-heading">
                <h3>Snapshot {selected.snapshot.version} · read-only</h3>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    focusVersionRef.current = selected.snapshot.version;
                    setInspected(null);
                  }}
                >
                  Close snapshot
                </button>
              </div>
              {selected.needsReview && (
                <p>
                  <span className="badge" data-role="snapshot-needs-review">
                    Needs review
                  </span>
                </p>
              )}
              <div className="field">
                <span className="field-label">Direction</span>
                <p data-role="snapshot-direction">
                  {selected.snapshot.direction || "No direction recorded."}
                </p>
              </div>
              <ul className="brief-evidence" data-role="snapshot-evidence">
                {selected.snapshot.evidence.map((item) => (
                  <EvidenceRow key={item.claimId} evidence={item} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </section>
  );
}

function EvidenceRow({ evidence }: { evidence: BriefEvidence }) {
  return (
    <li className="brief-evidence-row" data-claim-id={evidence.claimId}>
      <p data-part="claim">{evidence.text}</p>
      <p className="info" data-role="citation">
        {evidence.value}
      </p>
    </li>
  );
}
