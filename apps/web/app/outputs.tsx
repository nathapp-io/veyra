import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Format,
  OutputKind,
  Result,
  RevisionView,
} from "@veyra/contracts";

/**
 * One output kind's confirmed view, eligible brief selection and request
 * status. `initialized` marks that a successful load already chose the
 * default, so later reloads never silently select a replacement even when
 * the list was previously empty.
 */
type Slot = {
  view: RevisionView | null;
  selection: string | null;
  initialized: boolean;
  pending: boolean;
  error: string;
};

const EMPTY_SLOT: Slot = {
  view: null,
  selection: null,
  initialized: false,
  pending: false,
  error: "",
};

/** Post and Video are offered independently; Both offers each in turn. */
function offeredKinds(format: Format): OutputKind[] {
  return format === "Both" ? ["Post", "Video"] : [format];
}

/** The newest eligible brief choice; choices arrive newest first. */
function newestChoice(view: RevisionView): string | null {
  let newest: { snapshotId: string; briefVersion: number } | null = null;
  for (const candidate of view.choices) {
    if (newest === null || candidate.briefVersion > newest.briefVersion) {
      newest = candidate;
    }
  }
  return newest?.snapshotId ?? null;
}

function withSlot(
  slots: Record<OutputKind, Slot>,
  target: OutputKind,
  update: (slot: Slot) => Slot,
): Record<OutputKind, Slot> {
  const next: Record<OutputKind, Slot> = { ...slots };
  next[target] = update(slots[target]);
  return next;
}

/**
 * One topic's Outputs panel: the offered format controls, the brief selector
 * and draft on the left, and that kind's confirmed revision history on the
 * right. Each kind keeps its own confirmed view and selection, and a late
 * response from an earlier request, kind or topic session is discarded.
 */
export function OutputsPanel({
  topicId,
  format,
}: {
  topicId: string;
  format: Format;
}) {
  const offered = offeredKinds(format);
  const [kind, setKind] = useState<OutputKind>(offered[0]);
  const [slots, setSlots] = useState<Record<OutputKind, Slot>>(() => ({
    Post: { ...EMPTY_SLOT },
    Video: { ...EMPTY_SLOT },
  }));
  const [drafts, setDrafts] = useState<Record<OutputKind, string>>({
    Post: "",
    Video: "",
  });
  const requestRef = useRef(0);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const load = useCallback(
    async (target: OutputKind) => {
      const token = requestRef.current + 1;
      requestRef.current = token;
      setSlots((prev) => ({
        Post: {
          ...prev.Post,
          pending: target === "Post",
          error: target === "Post" ? "" : prev.Post.error,
        },
        Video: {
          ...prev.Video,
          pending: target === "Video",
          error: target === "Video" ? "" : prev.Video.error,
        },
      }));
      try {
        const response = await fetch(
          `/api/topics/${encodeURIComponent(topicId)}/outputs/${target}/revisions`,
          { cache: "no-store" },
        );
        // A response belongs to the request that started it and to this
        // mounted topic session; a later request or closed panel supersedes it.
        if (!aliveRef.current || requestRef.current !== token) return;
        if (!response.ok) throw Error("Revisions unavailable");
        const body: Result<RevisionView> = await response.json();
        if (!aliveRef.current || requestRef.current !== token) return;
        if (body.ret !== 0 || !body.data) {
          throw Error("Invalid revisions response");
        }
        const view = body.data;
        setSlots((prev) =>
          withSlot(prev, target, (slot) => {
            const selection = !slot.initialized
              ? newestChoice(view)
              : slot.selection !== null &&
                  view.choices.some(
                    (choice) => choice.snapshotId === slot.selection,
                  )
                ? slot.selection
                : null;
            return {
              view,
              selection,
              initialized: true,
              pending: false,
              error: "",
            };
          }),
        );
      } catch {
        if (!aliveRef.current || requestRef.current !== token) return;
        setSlots((prev) =>
          withSlot(prev, target, (slot) => ({
            ...slot,
            pending: false,
            error:
              slot.view === null
                ? "Could not load revisions. Check the API and try again."
                : "Could not refresh revisions. The confirmed history is still shown.",
          })),
        );
      }
    },
    [topicId],
  );

  useEffect(() => {
    void load(kind);
  }, [kind, load]);

  function selectBrief(snapshotId: string) {
    setSlots((prev) =>
      withSlot(prev, kind, (slot) => ({
        ...slot,
        selection: snapshotId === "" ? null : snapshotId,
      })),
    );
  }

  function editDraft(value: string) {
    setDrafts((prev) => ({ ...prev, [kind]: value }));
  }

  const slot = slots[kind];

  return (
    <section className="outputs" aria-label="Topic outputs" data-role="outputs">
      <div className="outputs-toolbar">
        <div
          className="outputs-kinds"
          role="group"
          aria-label="Output format"
          data-role="outputs-kinds"
        >
          {offered.map((option) => (
            <button
              key={option}
              type="button"
              className={kind === option ? "selected" : undefined}
              aria-pressed={kind === option}
              onClick={() => {
                if (option !== kind) setKind(option);
              }}
            >
              {option}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="secondary"
          onClick={() => void load(kind)}
          disabled={slot.pending}
        >
          Reload outputs
        </button>
      </div>

      {slot.error !== "" && (
        <div className="alert panel" role="alert" data-role="outputs-error">
          <p>{slot.error}</p>
          <button
            type="button"
            className="secondary"
            onClick={() => void load(kind)}
            disabled={slot.pending}
          >
            Reload
          </button>
        </div>
      )}
      {slot.pending && (
        <p className="info" role="status">
          {slot.view === null ? "Loading revisions…" : "Refreshing revisions…"}
        </p>
      )}

      <div className="outputs-panels">
        <section
          className="outputs-panel"
          data-role="outputs-panel"
          aria-label="Brief and draft"
        >
          <h3>{kind} editor</h3>
          {slot.view !== null &&
            (slot.view.choices.length === 0 ? (
              <p
                className="info outputs-empty"
                data-role="outputs-choices-empty"
              >
                Freeze a brief first.
              </p>
            ) : (
              <div className="field">
                <label htmlFor="outputs-brief">Brief</label>
                <select
                  id="outputs-brief"
                  data-role="outputs-brief"
                  value={slot.selection ?? ""}
                  onChange={(event) => selectBrief(event.target.value)}
                >
                  {slot.selection === null && (
                    <option value="">Select a brief</option>
                  )}
                  {slot.view.choices.map((choice) => (
                    <option key={choice.snapshotId} value={choice.snapshotId}>
                      Brief {choice.briefVersion}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          <div className="field">
            <label htmlFor="outputs-draft">Draft</label>
            <textarea
              id="outputs-draft"
              data-role="outputs-draft"
              rows={8}
              placeholder="Write the revision text"
              value={drafts[kind]}
              onChange={(event) => editDraft(event.target.value)}
            />
          </div>
        </section>

        <section
          className="outputs-panel"
          data-role="outputs-panel"
          aria-label="Revision history"
        >
          <h3>Revision history</h3>
          {slot.view !== null &&
            (slot.view.history.length === 0 ? (
              <p className="info outputs-empty" data-role="outputs-empty">
                No revisions yet.
              </p>
            ) : (
              <ol className="outputs-history" data-role="outputs-history">
                {slot.view.history.map((entry) => (
                  <li
                    key={entry.revision.id}
                    data-revision-id={entry.revision.id}
                    data-version={entry.revision.version}
                  >
                    <div className="outputs-row-heading">
                      <h4>
                        r{entry.revision.version} · Brief {entry.briefVersion}
                      </h4>
                      {entry.needsReview && (
                        <span className="outputs-review" data-role="needs-review">
                          Needs review
                        </span>
                      )}
                    </div>
                    <p className="outputs-text" data-part="revision-text">
                      {entry.revision.text}
                    </p>
                  </li>
                ))}
              </ol>
            ))}
        </section>
      </div>
    </section>
  );
}
