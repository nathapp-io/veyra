import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BriefEvidence,
  BriefSnapshot,
  BriefView,
  Result,
} from "@veyra/contracts";

type BriefPhase = "loading" | "ready" | "error" | "missing";
type Recovery = "" | "conflict" | "rejected" | "lost" | "stale";
type Notice = { tone: "error" | "status"; text: string };

/** The API counts raw Unicode code points before trimming. */
const DIRECTION_LIMIT = 4000;

const RECOVERY_TEXT: Record<Exclude<Recovery, "">, string> = {
  conflict:
    "The preview changed or there are no verified claims, so nothing was saved. Your direction is kept. Reload the evidence, then confirm the brief again.",
  rejected:
    "Could not save the brief, so nothing was confirmed. Your confirmed preview and direction are kept. Reload the evidence before confirming the brief again.",
  lost: "The response was lost, so the brief may have been confirmed. Reload the evidence to check the history before confirming again.",
  stale:
    "The evidence could not be refreshed, so the preview is not confirmed. Your direction is kept. Reload the evidence before confirming the brief again.",
};

/** Unpaired surrogates cannot be stored; the API rejects them too. */
function wellFormed(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** Why a draft cannot be frozen, mirroring the API's direction boundary. */
function directionProblem(raw: string): string {
  if (raw.includes("\0") || !wellFormed(raw)) {
    return "The direction contains characters that cannot be saved.";
  }
  if (Array.from(raw).length > DIRECTION_LIMIT) {
    return `Use at most ${DIRECTION_LIMIT} characters before trimming.`;
  }
  if (raw.trim() === "") return "Write a direction before confirming the brief.";
  return "";
}

/** The newest frozen snapshot, whatever order the history arrives in. */
export function headSnapshot(view: BriefView): BriefSnapshot | null {
  let head: BriefSnapshot | null = null;
  for (const entry of view.history) {
    if (head === null || entry.snapshot.version > head.version) {
      head = entry.snapshot;
    }
  }
  return head;
}

/**
 * Shows one topic's live evidence preview, author-written direction and
 * read-only snapshot history. The direction draft and the last confirmed view
 * are owned by Studio so they survive switching to Research and back, and are
 * only initialized from the confirmed head of this topic session. Inspecting
 * an older snapshot never replaces the live preview.
 */
export function BriefPanel({
  topicId,
  view,
  onView,
  direction,
  onDirectionChange,
  onInitialDirection,
  onCheckSources,
  onBackToTopics,
}: {
  topicId: string;
  /** The confirmed view of this topic session, or null before the first read. */
  view: BriefView | null;
  onView: (view: BriefView | null) => void;
  direction: string;
  onDirectionChange: (value: string) => void;
  onInitialDirection: (value: string) => void;
  onCheckSources: () => void;
  onBackToTopics: () => void;
}) {
  const [phase, setPhase] = useState<BriefPhase>(
    view === null ? "loading" : "ready",
  );
  const [pending, setPending] = useState(false);
  const [freezing, setFreezing] = useState(false);
  const [recovery, setRecovery] = useState<Recovery>("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState("");
  const [inspected, setInspected] = useState<string | null>(null);
  const requestRef = useRef(0);
  const aliveRef = useRef(true);
  const viewRef = useRef<BriefView | null>(view);
  // Blocks a second submission before React can render the pending state.
  const freezeRef = useRef(false);
  const historyRef = useRef<HTMLOListElement>(null);
  const focusVersionRef = useRef<number | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // The session's confirmed view is the source of truth: a remount after
  // Research starts from it while the returning read is still unanswered.
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  /** Publish one confirmed view synchronously and to the topic session. */
  const applyView = useCallback(
    (next: BriefView | null) => {
      viewRef.current = next;
      onView(next);
    },
    [onView],
  );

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
        applyView(null);
        setInspected(null);
        setRecovery("");
        setPhase("missing");
        return;
      }
      if (!response.ok) throw Error("Brief unavailable");
      const body: Result<BriefView> = await response.json();
      if (body.ret !== 0 || !body.data) throw Error("Invalid brief response");
      if (!aliveRef.current || requestRef.current !== token) return;
      applyView(body.data);
      setPhase("ready");
      // Confirmed evidence resolves any earlier write conflict, and the first
      // confirmed view seeds the session's draft.
      setRecovery("");
      setNotice(null);
      setAttempted(false);
      onInitialDirection(headSnapshot(body.data)?.direction ?? "");
    } catch {
      if (!aliveRef.current || requestRef.current !== token) return;
      if (viewRef.current === null) {
        setPhase("error");
        setError("Could not load the brief. Check the API and try again.");
      } else {
        // The confirmed view stays on screen, but the evidence is no longer
        // confirmed current, so freezing it waits for a successful refresh.
        setRecovery("stale");
        setError(
          "Could not refresh the brief. The confirmed preview is still shown.",
        );
      }
    } finally {
      if (aliveRef.current && requestRef.current === token) setPending(false);
    }
  }, [topicId, onInitialDirection, applyView]);

  useEffect(() => {
    void load();
  }, [load]);

  async function freeze() {
    // The synchronous guard runs before any pending state renders, so two
    // submissions in the same tick still leave exactly one write in flight.
    if (freezeRef.current) return;
    const current = viewRef.current;
    if (current === null) return;
    if (pending) {
      setAttempted(true);
      setNotice({
        tone: "error",
        text: "Wait for the brief to finish loading before confirming the brief.",
      });
      return;
    }
    if (recovery !== "") {
      setAttempted(true);
      setNotice({ tone: "error", text: RECOVERY_TEXT[recovery] });
      return;
    }
    if (directionProblem(direction) !== "") {
      setAttempted(true);
      return;
    }
    if (current.verified.length === 0) {
      setAttempted(true);
      setNotice({
        tone: "error",
        text: "Verify at least one claim in Research before confirming the brief.",
      });
      return;
    }

    freezeRef.current = true;
    setFreezing(true);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/topics/${encodeURIComponent(topicId)}/brief`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            direction: direction.trim(),
            previewToken: current.previewToken,
          }),
          cache: "no-store",
        },
      );
      // A late response from a closed or replaced session is discarded.
      if (!aliveRef.current) return;
      if (response.status === 404) {
        applyView(null);
        setInspected(null);
        setRecovery("");
        setNotice(null);
        setPhase("missing");
        return;
      }
      if (response.status === 409) {
        setRecovery("conflict");
        setNotice({ tone: "error", text: RECOVERY_TEXT.conflict });
        return;
      }
      if (!response.ok) {
        setRecovery("rejected");
        setNotice({ tone: "error", text: RECOVERY_TEXT.rejected });
        return;
      }
      const body: Result<BriefView> = await response.json();
      if (!aliveRef.current) return;
      if (body.ret !== 0 || !body.data) {
        setRecovery("rejected");
        setNotice({ tone: "error", text: RECOVERY_TEXT.rejected });
        return;
      }
      // The confirmed view carries the new head and a fresh preview token;
      // later freezes must submit this token, never an automatic replay.
      applyView(body.data);
      setPhase("ready");
      setRecovery("");
      setAttempted(false);
      const head = headSnapshot(body.data);
      setNotice({
        tone: "status",
        text: head
          ? `Saved snapshot ${head.version}.`
          : "The brief was saved.",
      });
    } catch {
      if (!aliveRef.current) return;
      setRecovery("lost");
      setNotice({ tone: "error", text: RECOVERY_TEXT.lost });
    } finally {
      freezeRef.current = false;
      if (aliveRef.current) setFreezing(false);
    }
  }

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
  const problem = directionProblem(direction);
  const showHint = problem !== "" && (attempted || direction !== "");

  return (
    <section className="brief" aria-label="Topic brief" aria-busy={pending || freezing}>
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
              disabled={pending || freezing}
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
                disabled={pending || freezing}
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
              <form
                className="brief-freeze"
                data-role="freeze-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void freeze();
                }}
              >
                <label className="field">
                  Direction
                  <textarea
                    id="brief-direction"
                    rows={4}
                    value={direction}
                    placeholder="What should the draft argue?"
                    aria-describedby={showHint ? "brief-direction-hint" : undefined}
                    onChange={(event) => onDirectionChange(event.target.value)}
                  />
                </label>
                {showHint && (
                  <p
                    className="info"
                    id="brief-direction-hint"
                    data-role="direction-hint"
                  >
                    {problem}
                  </p>
                )}
                <div className="brief-freeze-actions">
                  <button type="submit" className="primary">
                    Confirm brief
                  </button>
                  {freezing && (
                    <span className="info" role="status">
                      Confirming…
                    </span>
                  )}
                </div>
                {notice !== null && (
                  <div
                    className={
                      notice.tone === "error"
                        ? "alert panel brief-notice"
                        : "panel brief-notice"
                    }
                    role={notice.tone === "error" ? "alert" : "status"}
                    data-role="freeze-message"
                  >
                    <p>{notice.text}</p>
                    {recovery !== "" && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => void load()}
                        disabled={pending || freezing}
                      >
                        Reload evidence
                      </button>
                    )}
                  </div>
                )}
              </form>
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
                  disabled={freezing}
                >
                  Check sources
                </button>
              </section>
            </section>
            <section className="brief-panel" aria-label="Snapshot history">
              <h3>Snapshot history</h3>
              {orderedHistory.length === 0 ? (
                <p className="info">No confirmed briefs yet.</p>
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
