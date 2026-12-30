import { useState } from "react";
import {
  hour,
  localTime,
  totals,
  platforms,
  type Simulation,
  type Post,
  type Action,
  type Scenario,
} from "./simulation";
import { networks } from "../shared";

export function names(b: Simulation) {
  return [...new Set(b.posts.flatMap((p) => (p.campaign ? [p.campaign] : [])))];
}
type Controls = { b: Simulation; run: (action: Action) => boolean };
export function useBatchDraft() {
  const [text, write] = useState("");
  const [at, set] = useState("");
  const [spacing, space] = useState(24);
  const [scenarios, choose] = useState<Record<number, Scenario>>({});
  return {
    text,
    write,
    at,
    set,
    spacing,
    space,
    scenarios,
    choose,
    clear() {
      write("");
      set("");
      choose({});
      space(24);
    },
  };
}
export function Batch({
  draft,
  b,
  ids,
  campaign,
  run,
  done,
}: Controls & {
  draft: ReturnType<typeof useBatchDraft>;
  ids: number[];
  campaign: string;
  done: () => void;
}) {
  const { text, write, at, set, spacing, space, scenarios, choose } = draft;
  const lines = text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const first = at || localTime(b.now + hour);
  const start = Date.parse(first + "+08:00");
  const valid = Number.isFinite(start) && start > b.now;
  const rows = lines.slice(0, 31).map((copy, i) => ({
    copy,
    at: (valid ? start : b.now) + spacing * i * hour,
    scenario: scenarios[i] ?? ("normal" as Scenario),
  }));
  const count = lines.length * ids.length;
  return (
    <details className="comparison batch">
      <summary>Schedule multiple posts</summary>
      <p>
        Enter a campaign above and select destinations. Each nonempty line
        becomes a separate post on each selected account.
      </p>
      <label>
        Bulk captions
        <textarea
          value={text}
          rows={5}
          placeholder={"First caption\nSecond caption"}
          onChange={(e) => {
            write(e.target.value);
            choose({});
          }}
        />
      </label>
      <label>
        First delivery · MYT
        <input
          type="datetime-local"
          value={first}
          min={localTime(b.now)}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <label>
        Repeat every
        <select value={spacing} onChange={(e) => space(Number(e.target.value))}>
          {[1, 6, 12, 24, 48, 168].map((n) => (
            <option key={n} value={n}>
              {n < 24
                ? n + (n === 1 ? " hour" : " hours")
                : n / 24 + " day" + (n === 24 ? "" : "s")}
            </option>
          ))}
        </select>
      </label>
      <p>
        {lines.length} captions × {ids.length} accounts · {count} deliveries
      </p>
      {!valid ? (
        <p role="alert">Choose a future start time.</p>
      ) : lines.length > 31 ? (
        <p role="alert">Use up to 31 captions.</p>
      ) : (
        rows.map((r, i) => (
          <div className="plan-row" key={i}>
            <b>
              {i + 1} · {localTime(r.at).replace("T", " ")}
            </b>
            <p>{r.copy}</p>
            <select
              aria-label={"Scenario for caption " + (i + 1)}
              value={r.scenario}
              onChange={(e) =>
                choose({ ...scenarios, [i]: e.target.value as Scenario })
              }
            >
              <option value="normal">Success</option>
              <option value="throttle">Rate limited</option>
              <option value="fail">Fail once</option>
            </select>
          </div>
        ))
      )}
      {!campaign.trim() && <p>Enter a campaign name to continue.</p>}
      <button
        disabled={!valid || !campaign.trim() || !count || lines.length > 31}
        onClick={() => {
          if (
            confirm(
              "Schedule " +
                count +
                " simulated deliveries for " +
                campaign.trim() +
                "?\n" +
                ids
                  .map((id) => {
                    const a = b.accounts[id - 1];
                    return networks[a.network] + " · " + a.name;
                  })
                  .join("\n"),
            ) &&
            run({ op: "batch", accounts: ids, campaign, rows })
          ) {
            draft.clear();
            done();
          }
        }}
      >
        Schedule batch · {count}
      </button>
    </details>
  );
}

export function Progress({
  posts,
  now,
  hours,
}: {
  posts: Post[];
  now: number;
  hours: number;
}) {
  const published = posts.filter((p) => p.published !== undefined);
  const pending = published.flatMap((p) =>
    p.published! + hours * hour > now ? [p.published! + hours * hour] : [],
  );
  const complete = published.length - pending.length;
  return (
    <div className="window-progress" role="status">
      <progress
        aria-label="Measurement progress"
        max={published.length || 1}
        value={complete}
      />
      <p>
        {complete} of {published.length} published posts measured ·{" "}
        {pending.length} awaiting data
        {pending.length > 0
          ? " · Next result " +
            localTime(Math.min(...pending)).replace("T", " ") +
            " MYT"
          : ""}
      </p>
    </div>
  );
}

export function CampaignReport({
  b,
  hours,
  account,
  name,
  select,
}: {
  b: Simulation;
  hours: number;
  account: number;
  name: string;
  select: (n: string) => void;
}) {
  const [other, compare] = useState("");
  const options = names(b);
  if (!options.length) return null;
  const selected = [name, other].filter(
    (s, i) => s && (i === 0 || s !== name) && name,
  );
  const groups = selected.map((n) => {
    const posts = b.posts.filter(
      (p) => p.campaign === n && (!account || p.account === account),
    );
    return { n, posts, sum: totals(posts, b.now, hours) };
  });
  const rate = (r: ReturnType<typeof totals>) =>
    r.rate === undefined ? "" : r.rate.toFixed(2);
  function download() {
    const rows: (string | number)[][] = [
      [
        "Mode",
        "Campaign",
        "As of MYT",
        "Window hours",
        "Account",
        "Platform",
        "Deliveries",
        "Pending",
        "Failed",
        "Cancelled",
        "Published",
        "Measured",
        "Awaiting",
        "Views",
        "Likes",
        "Comments",
        "Follows",
        "Engagement percent",
      ],
    ];
    for (const { n, posts } of groups) {
      for (const network of ["all", ...platforms] as const) {
        const subset = posts.filter(
          (p) =>
            network === "all" || b.accounts[p.account - 1].network === network,
        );
        if (network !== "all" && !subset.length) continue;
        const r = totals(subset, b.now, hours);
        const count = (state: Post["state"]) =>
          subset.filter((p) => p.state === state).length;
        rows.push([
          "Simulated",
          n,
          localTime(b.now),
          hours,
          account ? b.accounts[account - 1].name : "All",
          network === "all" ? "Total" : networks[network],
          subset.length,
          count("scheduled") + count("retrying"),
          count("failed"),
          count("cancelled"),
          count("published"),
          r.count,
          count("published") - r.count,
          r.views,
          r.likes,
          r.comments,
          r.follows,
          rate(r),
        ]);
      }
    }
    const csv = rows
      .map((row) =>
        row
          .map((value) => {
            const s = String(value);
            return (
              '"' +
              (/^[\s]*[=+@-]/.test(s) ? "'" : "") +
              s.replaceAll('"', '""') +
              '"'
            );
          })
          .join(","),
      )
      .join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }),
    );
    a.download = "veyra-demo-" + hours + "h.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  return (
    <section className="campaign-report">
      <div className="line">
        <label>
          Report campaign
          <select
            value={name}
            onChange={(e) => {
              select(e.target.value);
              compare("");
            }}
          >
            <option value="">All posts</option>
            {options.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        {name && (
          <label>
            Compare with
            <select value={other} onChange={(e) => compare(e.target.value)}>
              <option value="">None</option>
              {options
                .filter((n) => n !== name)
                .map((n) => (
                  <option key={n}>{n}</option>
                ))}
            </select>
          </label>
        )}
      </div>
      {!name ? (
        <p>Choose a campaign to compare or download simulated results.</p>
      ) : (
        <>
          <div className="campaign-grid">
            {groups.map(({ n, posts, sum }) => (
              <article className="plan-row" key={n}>
                <h3>{n}</h3>
                <p>
                  {posts.length}{" "}
                  {posts.length === 1 ? "delivery" : "deliveries"} · {sum.count}{" "}
                  measured · {posts.filter((p) => p.state === "failed").length}{" "}
                  failed
                </p>
                <b>
                  {sum.count
                    ? sum.views.toLocaleString("en-US") +
                      " views · " +
                      rate(sum) +
                      "% engagement"
                    : "No complete windows"}
                </b>
                <p>
                  {sum.likes} likes · {sum.comments} comments · +{sum.follows}{" "}
                  follows
                </p>
              </article>
            ))}
          </div>
          <p>
            Simulated results for the selected account scope and window. The
            charts below show {name} only.
          </p>
          <button onClick={download}>Export campaign CSV</button>
        </>
      )}
    </section>
  );
}
