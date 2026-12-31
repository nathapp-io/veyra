import { useState } from "react";
import { assignmentLabels } from "./experiments";
import type {
  Account,
  Delivery,
  Attribution,
  Experiment,
} from "@veyra/contracts";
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

import { weekRange, when } from "./dates";
import { VideoResults } from "./video";
import { Coverage } from "./campaign-tools";
import { monday, performanceReport } from "./performance";

function exportReport(report: ReturnType<typeof performanceReport>) {
  const file = new Blob([JSON.stringify(report, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = "veyra-" + report.week + "-" + report.hours + "h.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Reports({
  now,
  experiments,
  accounts,
  posts,
  save,
  ask,
  filtered,
  openPosts,
}: {
  filtered: boolean;
  openPosts: () => void;
  now: number;
  experiments?: Experiment[];
  accounts: Account[];
  posts: Delivery[];
  save: Save;
  ask: Ask;
}) {
  const [hours, windowSize] = useState<24 | 168>(24);
  const [selected, select] = useState("");
  const weeks = [...new Set(posts.map((p) => monday(p.at)))].sort().reverse();
  const week = weeks.includes(selected) ? selected : "";
  const report = performanceReport(accounts, posts, hours, week);
  const assignments = assignmentLabels(experiments);
  const lookup = new Map(posts.map((p) => [p.id, p]));
  const importer = (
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
  );
  if (!posts.length)
    return (
      <>
        {importer}
        <div className="box">
          <h2>
            {filtered
              ? "No posted links in this selection"
              : "No posted links yet"}
          </h2>
          <p>
            After you post, open Manage post on the draft or reminder and record
            its public link. Return 24 hours later to enter views and
            interactions.
          </p>
          <button onClick={openPosts}>Open Posts</button>
        </div>
      </>
    );
  return (
    <>
      {importer}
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
      <div className="line">
        <label>
          Publication week
          <select value={week} onChange={(e) => select(e.target.value)}>
            <option value="">All weeks</option>
            {weeks.map((w) => (
              <option key={w} value={w}>
                {weekRange(w)}
              </option>
            ))}
          </select>
        </label>
        <button
          disabled={!report.rows.some((r) => r.records.length)}
          onClick={() => exportReport(report)}
        >
          Download private report
        </button>
      </div>
      <p>
        Weeks start Monday in Malaysia. Enter cumulative totals for the first{" "}
        {hours} hours only. Saving locks that window. Reports include private
        titles and links.
      </p>
      <VideoResults
        accounts={accounts}
        posts={posts.filter((p) => !week || monday(p.at) === week)}
        hours={hours}
      />
      <Coverage
        posts={posts.filter((p) => !week || monday(p.at) === week)}
        hours={hours}
        now={now}
      />
      {report.rows.map(({ records, groups }, index) => {
        const a = accounts[index];
        const measured = records.filter((r) => r.measurement);
        const included = records.filter((r) => !r.excluded);
        return (
          <section className="box" key={a.id}>
            <div className="line">
              <h3>{label(a)}</h3>
              <span className="pill">{a.brand}</span>
            </div>
            <p>
              {measured.length} of {records.length} measured · {included.length}{" "}
              comparable organic posts
            </p>
            {groups.map((g) => (
              <div key={g.name} className="comparison">
                <b>{g.name}</b>
                <p>
                  {g.rates.length} posts · {g.views} views · {g.interactions}{" "}
                  interactions
                </p>
                <p>{g.median.toFixed(2)} median interactions per 100 views</p>
                <p>
                  {g.hooks
                    .map(
                      (h) =>
                        h.hook +
                        " (" +
                        h.n +
                        ") " +
                        (h.median?.toFixed(2) ?? "—"),
                    )
                    .join(" · ")}
                </p>
                <p>
                  {g.suggestion ??
                    (g.hooks.some((h) => h.n < 3)
                      ? "Collect at least three question openings and three statement openings to compare them."
                      : "The medians are tied.")}
                </p>
                <button
                  disabled={g.rates.length < 3}
                  onClick={() =>
                    ask(
                      "Suggest one timing experiment for " +
                        networks[a.network] +
                        " using only this organic " +
                        g.name +
                        " group. Rates are interactions per 100 views in the first " +
                        hours +
                        " hours. Explain uncertainty and sample size. Avoid causal claims. Times in MYT.\n" +
                        JSON.stringify(
                          g.rates.slice(0, 50).map((r) => ({
                            rate: r.rate,
                            hook: r.hook,
                            time: local(lookup.get(r.variant)!.at).slice(
                              11,
                              16,
                            ),
                          })),
                        ),
                    )
                  }
                >
                  Suggest improvements · 3+ samples
                </button>
              </div>
            ))}
            {records.map((r) => (
              <MeasurementRow
                key={r.variant + hours}
                p={lookup.get(r.variant)!}
                assignment={assignments.get(r.variant)}
                hours={hours}
                save={save}
                excluded={r.excluded}
              />
            ))}
          </section>
        );
      })}
    </>
  );
}
function MeasurementRow({
  assignment,
  p,
  hours,
  save,
  excluded,
}: {
  assignment?: string;
  p: Delivery;
  hours: 24 | 168;
  save: Save;
  excluded: string | null;
}) {
  const m = p.metrics.find((m) => m.hours === hours);
  const end = Date.parse(p.at) + hours * 3600000;
  const d = m?.details;
  const prior = p.metrics.find((snapshot) => snapshot.details)?.details;
  const [format, chooseFormat] = useState(
    p.source?.kind ?? prior?.format ?? "Unknown",
  );
  return (
    <div className="outcome">
      <div className="line">
        <b>{p.title}</b>
        <span>{when(p.at)}</span>
        {p.url && (
          <a href={p.url} target="_blank" rel="noreferrer">
            Reported link ↗
          </a>
        )}
      </div>
      {assignment && (
        <p className="comparison">
          Planned · {assignment}. Record what actually happened, including any
          changes.
        </p>
      )}
      {m ? (
        <>
          <p>
            {m.views} views · {m.interactions} interactions ·{" "}
            {m.capturedAt
              ? "Saved permanently " + when(m.capturedAt)
              : "Legacy measurement"}
          </p>
          {d && (
            <p>
              {[
                d.format,
                d.hook,
                d.promotion,
                ...(d.completionPercent !== undefined
                  ? [d.completionPercent + "% completed"]
                  : []),
                d.definition,
                d.costSen === undefined
                  ? "Cost unknown"
                  : "RM " + (d.costSen / 100).toFixed(2),
              ].join(" · ")}
            </p>
          )}
          {excluded && <p>Excluded from comparison · {excluded}</p>}
        </>
      ) : end > Date.now() ? (
        <p>Window ends {when(end)}</p>
      ) : (
        <form
          className="line"
          onSubmit={form((f) => {
            const cost = value(f, "cost");
            const completion = value(f, "completion");
            const details: Attribution = {
              format,
              ...(completion !== ""
                ? { completionPercent: Number(completion) }
                : {}),
              hook: value(f, "hook") as Attribution["hook"],
              promotion: value(f, "promotion") as Attribution["promotion"],
              definition: value(f, "definition") as Attribution["definition"],
              ...(cost ? { costSen: Math.round(Number(cost) * 100) } : {}),
            };
            save({
              op: "measure",
              id: p.id,
              measurement: {
                hours,
                views: Number(value(f, "views")),
                interactions: Number(value(f, "interactions")),
                details,
              },
            });
          })}
        >
          <label>
            Views
            <input type="number" min="0" required name="views" />
          </label>
          <label>
            Interactions
            <input type="number" min="0" required name="interactions" />
          </label>
          <label>
            Post format
            <select
              name="format"
              disabled={!!p.source}
              value={format}
              onChange={(e) =>
                chooseFormat(e.target.value as Attribution["format"])
              }
            >
              <option>Unknown</option>
              <option>Post</option>
              <option>Video</option>
            </select>
          </label>
          {format === "Video" && (
            <label>
              Video completion (%)
              <input
                type="number"
                min="0"
                max="100"
                step="any"
                name="completion"
                placeholder="Optional"
              />
            </label>
          )}
          <label>
            Opening hook
            <select name="hook" defaultValue={prior?.hook}>
              <option>Unknown</option>
              <option>Question</option>
              <option>Statement</option>
              <option>Other</option>
            </select>
          </label>
          <label>
            Promotion
            <select name="promotion" defaultValue={prior?.promotion}>
              <option>Unknown</option>
              <option>Organic</option>
              <option>Paid</option>
            </select>
          </label>
          <label>
            Interaction definition
            <select name="definition" defaultValue={prior?.definition}>
              <option>Unknown</option>
              <option>Likes and comments</option>
              <option>All interactions</option>
            </select>
          </label>
          <label>
            Production cost (RM)
            <input
              type="number"
              min="0"
              step="0.01"
              name="cost"
              defaultValue={
                prior?.costSen === undefined ? "" : prior.costSen / 100
              }
            />
          </label>
          <button>Save</button>
        </form>
      )}
    </div>
  );
}
