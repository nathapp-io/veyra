import { useState, useEffect } from "react";
import type { Delivery } from "@veyra/contracts";
import { form, iso, local, type Save } from "./shared";
import { when } from "./dates";

interface Draft {
  rendition?: import("./video").RenditionDraft;
  baseline?: string;
  text?: string;
  at?: string;
  url?: string;
  media?: string;
  receiptId?: string;
  /** A typed image description that is not saved yet. */
  alt?: string;
}

// Keep local edits across filters and tab changes. Only a successful save
// clears the fields it persisted, leaving unrelated forms untouched.
export function useDeliveryDrafts(posts?: Delivery[]) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  useEffect(() => {
    if (!posts) return;
    const byId = new Map(posts.map((p) => [p.id, p]));
    setDrafts((current) => {
      let next = current;
      for (const [id, draft] of Object.entries(current)) {
        const post = byId.get(id);
        if (
          !draft.rendition ||
          (post?.state === "draft" &&
            !post.dispatch &&
            draft.rendition.source === JSON.stringify(post.production))
        )
          continue;
        if (next === current) next = { ...current };
        next[id] = { ...draft, rendition: undefined };
      }
      return next;
    });
  }, [posts]);
  const pending = (id: string) =>
    !!(drafts[id]?.baseline || drafts[id]?.rendition);
  return {
    pending,
    dirty: Object.keys(drafts).some(
      (id) => pending(id) || drafts[id]?.alt !== undefined,
    ),
    get: (id: string): Draft => drafts[id] ?? {},
    update: (id: string, patch: Draft) =>
      setDrafts((previous) => ({
        ...previous,
        [id]: { ...previous[id], ...patch },
      })),
    clear: (id: string) =>
      setDrafts((previous) => {
        const next = { ...previous };
        delete next[id];
        return next;
      }),
  };
}
export type DeliveryDrafts = ReturnType<typeof useDeliveryDrafts>;

export function DeliveryEditor({
  post: p,
  posts,
  drafts,
  save,
}: {
  post: Delivery;
  posts: Delivery[];
  drafts: DeliveryDrafts;
  save: Save;
}) {
  const draft = drafts.get(p.id);
  const update = (patch: Draft) => drafts.update(p.id, patch);
  const clear = () => drafts.clear(p.id);
  const baseline = JSON.stringify([
    p.text,
    p.at,
    p.state,
    p.dispatch?.approval,
    p.history.length,
  ]);
  const conflict = draft.baseline !== undefined && draft.baseline !== baseline;
  const edit = (patch: Draft) =>
    update({ baseline: draft.baseline ?? baseline, ...patch });
  const reset = () =>
    update({ text: undefined, at: undefined, baseline: undefined });
  const text = draft.text ?? p.text;
  const at = draft.at ?? local(p.at);
  const uncertain = p.dispatch?.state === "uncertain";
  const receipts = uncertain
    ? posts.filter(
        (q) => q.account === p.account && q.imported && q.state === "recorded",
      )
    : [];
  const receipt = receipts.find((q) => q.id === draft.receiptId);
  return (
    <details>
      <summary>Manage post</summary>
      {uncertain ? (
        <>
          <p>
            Check this account on the network. If the post appeared, match its
            imported receipt or enter the public URL below.
          </p>
          {receipts.length > 0 && (
            <form
              onSubmit={form(() => {
                if (
                  receipt &&
                  confirm(
                    "Merge this receipt into the planned post?\n" +
                      (receipt.url ?? receipt.title),
                  )
                )
                  save(
                    { op: "reconcile", id: p.id, receiptId: receipt.id },
                    clear,
                  );
              })}
            >
              <label>
                Imported receipt
                <select
                  required
                  value={receipt?.id ?? ""}
                  onChange={(e) => update({ receiptId: e.target.value })}
                >
                  <option value="">Choose a matching post</option>
                  {receipts.map((q) => (
                    <option key={q.id} value={q.id}>
                      {when(q.at)} · {q.title} · {q.remoteId ?? q.url}
                    </option>
                  ))}
                </select>
              </label>
              {receipt && (
                <>
                  <p>{receipt.text}</p>
                  {receipt.url && (
                    <a
                      target="_blank"
                      rel="noopener noreferrer"
                      href={receipt.url}
                    >
                      Check imported post ↗
                    </a>
                  )}
                </>
              )}
              <button disabled={!receipt}>Merge imported receipt</button>
            </form>
          )}
        </>
      ) : (
        <form
          onSubmit={form(() => {
            if (!conflict)
              save({ op: "edit", id: p.id, text, at: iso(at) }, reset);
          })}
        >
          <textarea
            required
            name="text"
            aria-label="Edited copy"
            value={text}
            onChange={(e) => edit({ text: e.target.value })}
          />
          <input
            type="datetime-local"
            required
            name="at"
            aria-label="Change time"
            value={at}
            onChange={(e) => edit({ at: e.target.value })}
          />
          {conflict && (
            <div role="alert">
              <p>
                This post changed while you were editing. Compare your draft
                above with the saved version.
              </p>
              <p>
                {when(p.at)} · {p.state}
              </p>
              <p>{p.text}</p>
              <button type="button" onClick={reset}>
                Use saved version
              </button>
              <button type="button" onClick={() => update({ baseline })}>
                Keep my edits
              </button>
            </div>
          )}
          <button disabled={conflict}>Save as draft</button>
          {draft.baseline && !conflict && (
            <button
              type="button"
              onClick={() => {
                if (confirm("Discard the edited copy and time?")) reset();
              }}
            >
              Discard post edits
            </button>
          )}
        </form>
      )}
      <form
        className="line"
        onSubmit={form(() =>
          save({ op: "record", id: p.id, url: draft.url ?? "" }, clear),
        )}
      >
        <input
          type="url"
          required
          name="url"
          placeholder="Public post URL"
          value={draft.url ?? ""}
          onChange={(e) => update({ url: e.target.value })}
        />
        <button disabled={drafts.pending(p.id)}>Record manual post</button>
      </form>
    </details>
  );
}
