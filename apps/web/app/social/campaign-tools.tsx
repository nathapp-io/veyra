import { useState } from "react";
import type { Account, Delivery } from "@veyra/contracts";
import { label, local, type Save } from "./shared";
import { when } from "./dates";
import { performanceReport } from "./performance";
import { downloadCsv } from "./csv";

type Scope = { accounts: Account[]; posts: Delivery[]; now: number };
export function coverage(posts: Delivery[], hours: number, now: number) {
  const recorded = posts.filter((p) => p.state === "recorded");
  const missing = recorded.filter(
    (p) => !p.metrics.some((m) => m.hours === hours),
  );
  const upcoming = missing
    .map((p) => Date.parse(p.at) + hours * 3600000)
    .filter((at) => at > now);
  return {
    total: recorded.length,
    measured: recorded.length - missing.length,
    due: missing.length - upcoming.length,
    waiting: upcoming.length,
    next: upcoming.length ? when(Math.min(...upcoming)) : "",
  };
}
export function Coverage({
  posts,
  hours,
  now,
}: {
  posts: Delivery[];
  hours: number;
  now: number;
}) {
  const c = coverage(posts, hours, now);
  if (!c.total)
    return (
      <div className="coverage">
        <p>No recorded posts to measure yet.</p>
      </div>
    );
  return (
    <div className="coverage" role="status">
      <progress
        aria-label="Measurement progress"
        max={c.total}
        value={c.measured}
      />
      <p>
        {c.measured} of {c.total} recorded posts measured · {c.due} ready for
        entry · {c.waiting} still collecting
        {c.next ? " · Next window closes " + c.next : ""}
      </p>
    </div>
  );
}
export function Compare({
  accounts,
  posts,
  now,
  names,
}: Scope & { names: string[] }) {
  const [hours, set] = useState<24 | 168>(24);
  const [first, pick] = useState(""),
    [second, compare] = useState("");
  const primary = names.includes(first) ? first : names[0];
  const other = names.includes(second) && second !== primary ? second : "";
  const groups = [primary, other].filter(Boolean).map((name) => {
    const group = posts.filter((p) => p.campaign === name);
    const rows = performanceReport(accounts, group, hours, "").rows.filter(
      (r) => group.some((p) => p.account === r.account),
    );
    return { name, group, rows };
  });
  function download() {
    const data: (string | number)[][] = [
      [
        "Brand",
        "Campaign",
        "Window hours",
        "As of MYT",
        "Platform",
        "Account",
        "Language",
        "Deliveries",
        "Draft",
        "Scheduled",
        "Paused",
        "Retry eligible",
        "Cancelled",
        "Recorded",
        "Measured",
        "Ready for entry",
        "Still collecting",
        "Comparable organic posts",
        "Organic views",
        "Organic interactions",
        "Format and definition",
        "Median interactions per 100 views",
      ],
    ];
    for (const { name, group, rows } of groups)
      for (const r of rows) {
        const subset = group.filter((p) => p.account === r.account);
        const c = coverage(subset, hours, now);
        const count = (s: string) => subset.filter((p) => p.state === s).length;
        const base = [
          r.brand,
          name,
          hours,
          local(new Date(now).toISOString()),
          r.network,
          r.name,
          r.language,
        ];
        data.push([
          ...base,
          subset.length,
          count("draft"),
          count("scheduled"),
          count("paused"),
          subset.filter((p) => p.retryable).length,
          count("cancelled"),
          c.total,
          c.measured,
          c.due,
          c.waiting,
          "",
          "",
          "",
          "Account summary",
          "",
        ]);
        for (const g of r.groups)
          data.push([
            ...base,
            ...Array(10).fill(""),
            g.rates.length,
            g.views,
            g.interactions,
            g.name,
            g.median.toFixed(2),
          ]);
      }
    downloadCsv(data, "veyra-campaigns-" + hours + "h.csv");
  }
  if (!primary) return null;
  return (
    <section className="box">
      <h2>Campaign reports</h2>
      <div className="line">
        <label>
          Report campaign
          <select
            value={primary}
            onChange={(e) => {
              pick(e.target.value);
              compare("");
            }}
          >
            {names.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          Compare with
          <select value={other} onChange={(e) => compare(e.target.value)}>
            <option value="">None</option>
            {names
              .filter((s) => s !== primary)
              .map((n) => (
                <option key={n}>{n}</option>
              ))}
          </select>
        </label>
        <label>
          Measurement window
          <select
            value={hours}
            onChange={(e) => set(Number(e.target.value) as 24 | 168)}
          >
            <option value={24}>First 24 hours</option>
            <option value={168}>First 7 days</option>
          </select>
        </label>
        <button onClick={download}>Export campaign CSV</button>
      </div>
      <div className="grid">
        {groups.map(({ name, group, rows }) => (
          <article className="campaign-card" key={name}>
            <h3>{name}</h3>
            <p>
              {group.length} deliveries ·{" "}
              {group.filter((p) => p.state === "scheduled").length} scheduled ·{" "}
              {group.filter((p) => p.retryable).length} eligible for retry
            </p>
            <Coverage posts={group} now={now} hours={hours} />
            {rows.map((r) => (
              <div key={r.account}>
                <b>{label(accounts.find((a) => a.id === r.account)!)}</b>
                {!r.groups.length && <p>No comparable organic data yet.</p>}
                {r.groups.map((g) => (
                  <p key={g.name}>
                    {g.name} · {g.rates.length} posts · {g.views} views ·{" "}
                    {g.interactions} interactions · {g.median.toFixed(2)} median
                    interactions per 100 views
                  </p>
                ))}
              </div>
            ))}
          </article>
        ))}
      </div>
      <p>
        Counts include all saved measurements. Performance groups use comparable
        organic posts only. CSV includes account names and excludes captions and
        links.
      </p>
    </section>
  );
}

export function BatchPlanner({
  accounts,
  save,
  now,
}: {
  accounts: Account[];
  save: Save;
  now: number;
}) {
  const [campaign, name] = useState("");
  const [text, write] = useState("");
  const [at, set] = useState(() =>
    local(new Date((now || Date.now()) + 3600000).toISOString()),
  );
  const [gap, space] = useState(24);
  const [ids, choose] = useState<string[]>([]);
  const [edits, edit] = useState<Record<string, string>>({});
  const active = accounts.filter((a) => !a.paused);
  const selected = active.filter((a) => ids.includes(a.id));
  const lines = text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const start = Date.parse(at + "+08:00");
  const valid =
    Number.isFinite(start) &&
    start > now &&
    start + lines.length * gap * 3600000 < 253402300800000;
  const rows = lines.slice(0, 31).map((line, i) => ({
    title: campaign.trim() + " · " + (i + 1),
    variants: selected.map((a) => ({
      account: a.id,
      text: edits[a.id + ":" + i] ?? line,
      at: new Date((valid ? start : 0) + gap * i * 3600000).toISOString(),
    })),
  }));
  const count = lines.length * selected.length;
  const disabled =
    !campaign.trim() ||
    !count ||
    !valid ||
    lines.length > 31 ||
    count > 500 ||
    rows.some((r) =>
      r.variants.some((v) => !v.text.trim() || v.text.length > 10000),
    );
  function submit(schedule: boolean) {
    if (
      disabled ||
      !confirm(
        (schedule ? "Schedule manual reminders" : "Save drafts") +
          " for " +
          campaign.trim() +
          " · " +
          count +
          " deliveries?\n" +
          selected.map(label).join("\n") +
          "\nNothing will be sent to a network.",
      )
    )
      return;
    save({ op: "batch", campaign: campaign.trim(), rows, schedule }, () => {
      write("");
      edit({});
      name("");
      choose([]);
    });
  }
  return (
    <details className="box bulk-plan">
      <summary>Schedule multiple posts</summary>
      <p>
        Standalone captions only. Use New post for approved topic revisions or
        attachments. Each line creates a post for every selected account.
        Editing the list resets individual changes.
      </p>
      <label>
        Batch campaign
        <input
          list="campaign-names"
          maxLength={80}
          value={campaign}
          onChange={(e) => name(e.target.value)}
        />
      </label>
      <label>
        Bulk captions
        <textarea
          value={text}
          onChange={(e) => {
            write(e.target.value);
            edit({});
          }}
          placeholder="One caption per line, up to 31"
        />
      </label>
      <div className="line">
        <label>
          First delivery · MYT
          <input
            type="datetime-local"
            value={at}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <label>
          Repeat every
          <select value={gap} onChange={(e) => space(Number(e.target.value))}>
            {[1, 6, 12, 24, 48, 168].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? "1 hour" : n + " hours"}
              </option>
            ))}
          </select>
        </label>
        <button
          onClick={() =>
            choose(
              selected.length === active.length ? [] : active.map((a) => a.id),
            )
          }
        >
          {selected.length === active.length
            ? "Clear selection"
            : "Select all active"}
        </button>
      </div>
      <div className="line">
        {active.map((a) => (
          <label key={a.id}>
            <input
              type="checkbox"
              checked={ids.includes(a.id)}
              onChange={(e) =>
                choose(
                  e.target.checked
                    ? [...ids, a.id]
                    : ids.filter((id) => id !== a.id),
                )
              }
            />{" "}
            {label(a)}
          </label>
        ))}
      </div>
      <p>
        {lines.length} captions × {selected.length} accounts · {count}{" "}
        deliveries
      </p>
      {!valid && <p role="alert">Choose a future time.</p>}
      {(lines.length > 31 || count > 500) && (
        <p role="alert">Use up to 31 captions and 500 deliveries.</p>
      )}
      {selected.some((a) => a.network === "x") && (
        <p>
          Review each X caption. Similar scheduled or recorded posts will block
          scheduling.
        </p>
      )}
      {valid &&
        count > 0 &&
        count <= 500 &&
        lines.length <= 31 &&
        rows.map((r, i) => (
          <details key={i}>
            <summary>
              {when(r.variants[0].at)} · {lines[i].slice(0, 75)} · Edit variants
            </summary>
            {r.variants.map((v, j) => (
              <label key={v.account}>
                {label(selected[j])}
                <textarea
                  maxLength={10000}
                  value={v.text}
                  onChange={(e) =>
                    edit({ ...edits, [v.account + ":" + i]: e.target.value })
                  }
                />
              </label>
            ))}
          </details>
        ))}
      <div className="line">
        <button disabled={disabled} onClick={() => submit(false)}>
          Save batch drafts
        </button>
        <button
          className="primary"
          disabled={disabled}
          onClick={() => submit(true)}
        >
          Schedule batch · {count}
        </button>
      </div>
    </details>
  );
}
