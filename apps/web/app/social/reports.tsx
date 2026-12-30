import { useState } from "react";
import type { Account, Delivery } from "@veyra/contracts";
import {
  Destinations,
  form,
  label,
  local,
  iso,
  networks,
  value,
  type Save,
  type Ask,
} from "./shared";

export function Reports({
  accounts,
  posts,
  save,
  ask,
}: {
  accounts: Account[];
  posts: Delivery[];
  save: Save;
  ask: Ask;
}) {
  const [hours, windowSize] = useState<24 | 168>(24);
  return (
    <>
      <details className="box">
        <summary>Import historical post by URL</summary>
        <form
          key={posts.length}
          onSubmit={form((f) =>
            save({
              op: "import",
              account: value(f, "account"),
              url: value(f, "url"),
              at: iso(value(f, "at")),
              title: value(f, "title"),
              text: value(f, "text"),
            }),
          )}
        >
          <Destinations accounts={accounts} />
          <input required name="title" placeholder="Title" />
          <input required type="url" name="url" placeholder="Public post URL" />
          <input
            required
            type="datetime-local"
            name="at"
            aria-label="Published at"
          />
          <textarea name="text" required placeholder="Post text" />
          <button>Import post</button>
        </form>
      </details>
      <div className="line">
        <h2>Performance</h2>
        {([24, 168] as const).map((h) => (
          <button
            key={h}
            aria-pressed={hours === h}
            onClick={() => windowSize(h)}
          >
            {h === 24 ? "24 hours" : "7 days"}
          </button>
        ))}
      </div>
      <p>
        Enter cumulative views and interactions for the selected window. Missing
        measurements are excluded.
      </p>
      {accounts.map((a) => {
        const rows = posts.filter((p) => p.account === a.id),
          samples = rows.flatMap((p) =>
            p.metrics
              .filter((m) => m.hours === hours)
              .map((m) => ({
                ...m,
                time: local(p.at).slice(11, 16),
                kind: p.source?.kind ?? "Other",
              })),
          );
        const views = samples.reduce((sum, s) => sum + s.views, 0),
          engaged = samples.reduce((sum, s) => sum + s.interactions, 0);
        return (
          <div className="box" key={a.id}>
            <h3>{label(a)}</h3>
            <p>
              {samples.length} of {rows.length} measured ·{" "}
              {samples.length
                ? views + " views · " + engaged + " interactions"
                : "No data"}{" "}
              {views > 0
                ? "· " +
                  ((100 * engaged) / views).toFixed(2) +
                  " interactions per 100 views"
                : ""}
            </p>
            <button
              disabled={samples.length < 3}
              onClick={() =>
                ask(
                  "Suggest one timing experiment and one content format to try on " +
                    networks[a.network] +
                    ". Compare only like formats. Explain uncertainty, missing data and sample size. Do not claim causation. Each row covers " +
                    hours +
                    " hours. Times are MYT.\n" +
                    JSON.stringify(samples.slice(0, 50)),
                )
              }
            >
              Suggest improvements · 3+ samples
            </button>
            {rows.map((p) => {
              const m = p.metrics.find((m) => m.hours === hours);
              return (
                <form
                  key={p.id + hours}
                  className="line"
                  onSubmit={form((f) =>
                    save({
                      op: "measure",
                      id: p.id,
                      measurement: {
                        hours,
                        views: Number(value(f, "views")),
                        interactions: Number(value(f, "interactions")),
                      },
                    }),
                  )}
                >
                  <b>{p.title}</b>
                  <label>
                    Views
                    <input
                      type="number"
                      min="0"
                      required
                      name="views"
                      defaultValue={m?.views}
                    />
                  </label>
                  <label>
                    Interactions
                    <input
                      type="number"
                      min="0"
                      required
                      name="interactions"
                      defaultValue={m?.interactions}
                    />
                  </label>
                  <button>{m ? "Update" : "Save"}</button>
                </form>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
