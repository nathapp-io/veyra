import { useState } from "react";
import type { SocialView, Account } from "@veyra/contracts";
import { monday, weeklyBrief } from "./performance";
import { label, local, form, value } from "./shared";
import {
  candidates,
  propose,
  outcomes,
  type Limits,
  type Choices,
} from "./planning";

const day = 86400000;
function dateAt(time: number) {
  return new Date(time).toISOString().slice(0, 10);
}
const empty: Choices = { locked: [], dismissed: [] };

function Review({
  board,
  account,
  now,
}: {
  board: SocialView;
  account: Account;
  now: number;
}) {
  const [report, set] = useState("");
  const cutoff = dateAt(
    Date.parse(monday(new Date(now - day).toISOString())) - 7 * day,
  );
  return (
    <details className="box">
      <summary>Compare two completed weeks</summary>
      <p>
        Choose comparable weeks for {label(account)}. Choose an organic
        engagement measure. Include only weeks managed entirely by the stated
        method.
      </p>
      <form
        onChange={() => set("")}
        onSubmit={form((f) => {
          const weeks = ["Manual", "Assisted"].map((k) => value(f, k));
          if (weeks[0] === weeks[1]) return set("Choose two different weeks.");
          const [a, b] = weeks.map((w) =>
            outcomes(
              board.posts,
              account,
              w,
              value(f, "format"),
              now,
              value(f, "definition"),
            ),
          );
          const saved =
            Number(value(f, "Manual time")) - Number(value(f, "Assisted time"));
          const corrections =
            Number(value(f, "Assisted edits")) -
            Number(value(f, "Manual edits"));
          const show = (n?: number) =>
            n === undefined ? "unavailable" : n.toFixed(2);
          const worse =
            (a.cost !== undefined && b.cost !== undefined && b.cost > a.cost) ||
            (a.retention !== undefined &&
              b.retention !== undefined &&
              b.retention < a.retention) ||
            corrections > 0 ||
            saved < 0;
          set(
            [
              "Manual → assisted · 24h measurements",
              "Included posts " +
                a.n +
                "/" +
                a.total +
                " → " +
                b.n +
                "/" +
                b.total,
              "Minutes saved " +
                saved +
                " · Change in corrections " +
                corrections,
              "Sen per interaction " + show(a.cost) + " → " + show(b.cost),
              ...(value(f, "format") === "Video"
                ? [
                    "Mean completion (%) " +
                      show(a.retention) +
                      " → " +
                      show(b.retention),
                  ]
                : []),
              worse
                ? "A measure worsened. Return to manual planning and review the differences."
                : "Check missing data and audience changes before drawing conclusions.",
            ].join("\n"),
          );
        })}
      >
        <label>
          Comparison format
          <select name="format">
            <option>Post</option>
            <option>Video</option>
          </select>
        </label>
        <label>
          Meaningful engagement
          <select name="definition">
            <option>All interactions</option>
            <option>Likes and comments</option>
          </select>
        </label>
        {["Manual", "Assisted"].map((k) => (
          <div className="line" key={k}>
            <label>
              {k} Monday
              <input
                required
                type="date"
                name={k}
                min="1970-01-05"
                step={7}
                max={cutoff}
              />
            </label>
            <label>
              {k} minutes
              <input required type="number" min={0} name={k + " time"} />
            </label>
            <label>
              {k} corrections
              <input required type="number" min={0} name={k + " edits"} />
            </label>
          </div>
        ))}
        <button>Compare weeks</button>
        {report && <p role="status">{report}</p>}
      </form>
    </details>
  );
}

export function Planner({
  board,
  brand,
  account,
  now,
}: {
  board: SocialView;
  brand: string;
  account: string;
  now: number;
}) {
  const [limits, configure] = useState<Limits>();
  const [history, update] = useState<Choices[]>([empty]);
  const [message, warn] = useState("");
  const scope =
    brand ||
    board.accounts.find((a) => a.id === account)?.brand ||
    (board.brands.length === 1 ? board.brands[0] : "");
  if (!scope)
    return (
      <div className="box">
        Select one brand or account above to plan a week.
      </div>
    );
  const next = dateAt(
    Date.parse(monday(new Date(now).toISOString())) + 7 * day,
  );
  const drafts = candidates(board, scope, account);
  const selected = board.accounts.find((a) => a.id === account);
  const byId = new Map(board.accounts.map((a) => [a.id, a]));
  const posts = new Map(board.posts.map((p) => [p.id, p]));
  const choices = history[history.length - 1];
  const calculate = (l: Limits, c: Choices) =>
    propose(
      board,
      l,
      c,
      weeklyBrief(
        board.accounts.filter(
          (a) => a.brand === scope && (!account || a.id === account),
        ),
        board.posts,
        24,
        l.week,
        now,
      ).cards,
      now,
    );
  const plan =
    limits && limits.week >= next ? calculate(limits, choices) : undefined;
  function change(c: Choices) {
    update([...history, c]);
  }
  const lines = plan
    ? [
        ...plan.slots.map((s) => ({ ...s, existing: false })),
        ...plan.existing.map((p) => ({
          id: p.id,
          at: p.at,
          existing: true,
          reason: "Already on calendar",
        })),
      ].sort((a, b) => a.at.localeCompare(b.at))
    : [];
  function describe(row: (typeof lines)[number]) {
    const p = posts.get(row.id)!;
    return (
      local(row.at).replace("T", " ") +
      " MYT · " +
      label(byId.get(p.account)!) +
      " · " +
      p.title +
      " · " +
      row.reason +
      (row.existing
        ? ""
        : " · MYR " +
          (limits!.costs[row.id] / 100).toFixed(2) +
          (choices.locked.some((s) => s.id === row.id) ? " · Locked" : ""))
    );
  }
  return (
    <>
      <div className="box">
        <h2>Plan a week · {scope}</h2>
        <p>
          Preview saved drafts only. No reminders or live changes. Switching
          filters, changing saved data or leaving the page clears the preview.
        </p>
        {!drafts.length ? (
          <p>
            No eligible drafts. Save a draft for an active account with an
            up-to-date source.
          </p>
        ) : (
          <form
            onChange={() =>
              warn("Settings changed. Generate again to update the preview.")
            }
            onSubmit={form((f) => {
              const l = {
                brand: scope,
                account,
                week: value(f, "week"),
                budget: Math.round(Number(value(f, "budget")) * 100),
                frequency: Number(value(f, "frequency")),
                hour: Number(value(f, "hour")),
                costs: Object.fromEntries(
                  drafts
                    .filter((p) => value(f, "cost-" + p.id) !== "")
                    .map((p) => [
                      p.id,
                      Math.round(Number(value(f, "cost-" + p.id)) * 100),
                    ]),
                ),
              };
              try {
                if (choices.locked.length && limits?.week !== l.week)
                  throw Error("Unlock suggestions before changing weeks.");
                const retained = limits?.week === l.week ? choices : empty;
                calculate(l, retained);
                configure(l);
                update([retained]);
                warn("");
              } catch (e) {
                warn((e as Error).message);
              }
            })}
          >
            <div className="line">
              <label>
                Week starting Monday
                <input
                  required
                  type="date"
                  name="week"
                  min={next}
                  step={7}
                  defaultValue={next}
                />
              </label>
              <label>
                Remaining MYR
                <input
                  required
                  type="number"
                  name="budget"
                  min="0"
                  step="0.01"
                  max="1000000"
                  defaultValue="100"
                />
              </label>
              <label>
                Posts per account
                <input
                  required
                  type="number"
                  name="frequency"
                  min="1"
                  max="7"
                  defaultValue="3"
                />
              </label>
              <label>
                Default MYT hour
                <input
                  required
                  type="number"
                  name="hour"
                  min="0"
                  max="23"
                  defaultValue="10"
                />
              </label>
            </div>
            <p>
              Enter the extra cost per draft. Leave blank to skip or enter zero
              for free. Scheduled and recorded posts count toward the weekly
              limit. Each suggestion needs a separate free day on its account.
            </p>
            {drafts.map((p) => (
              <div className="line" key={p.id}>
                <label>
                  {p.title} · {label(byId.get(p.account)!)} · MYR
                  <input
                    type="number"
                    min="0"
                    max="1000000"
                    step="0.01"
                    name={"cost-" + p.id}
                    placeholder="Skip"
                  />
                </label>
              </div>
            ))}
            <button className="primary">Generate week</button>
          </form>
        )}
        {message && <p role="status">{message}</p>}
      </div>
      {limits && !plan && (
        <button
          onClick={() => {
            configure(undefined);
            update([empty]);
            warn("");
          }}
        >
          Clear expired week
        </button>
      )}
      {plan && limits && (
        <div className="box">
          <h2>Week of {limits.week}</h2>
          <p>
            {plan.slots.length} proposed · MYR {(plan.spent / 100).toFixed(2)}{" "}
            of {(limits.budget / 100).toFixed(2)} · {limits.frequency} per
            account · {choices.dismissed.length} dismissed
          </p>
          <p>
            Suggestions use organic 24h interactions per 100 views. Opening
            style is estimated from punctuation. Unlinked drafts count as posts.
            Timing experiments can override the default hour.
          </p>
          <div className="line">
            <button
              disabled={history.length === 1}
              onClick={() => update(history.slice(0, -1))}
            >
              Undo
            </button>
            <button
              onClick={() => {
                configure(undefined);
                update([empty]);
                warn("");
              }}
            >
              Discard preview
            </button>
            <button
              disabled={!lines.length || !!message}
              onClick={() => {
                const url = URL.createObjectURL(
                  new Blob(
                    [
                      [
                        "Proposal · " + scope + " · " + limits.week,
                        "Estimated MYR " +
                          (plan.spent / 100).toFixed(2) +
                          " of " +
                          (limits.budget / 100).toFixed(2) +
                          " · " +
                          limits.frequency +
                          " posts per account",
                        ...lines.map(describe),
                      ].join("\n"),
                    ],
                    { type: "text/plain" },
                  ),
                );
                const a = document.createElement("a");
                a.href = url;
                a.download = "proposal-" + limits.week + ".txt";
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              Download proposal
            </button>
          </div>
          {!plan.slots.length && (
            <p>
              No more drafts fit. Check costs, occupied days and the weekly
              limit.
            </p>
          )}
          {lines.map((row) => {
            const locked = choices.locked.some((s) => s.id === row.id);
            return (
              <div key={row.id} className="box">
                <b>
                  {row.existing ? "Existing" : "Proposed"} ·{" "}
                  {local(row.at).replace("T", " ")} MYT
                </b>
                <span>{label(byId.get(posts.get(row.id)!.account)!)}</span>
                <h3>{posts.get(row.id)!.title}</h3>
                <span>{row.reason}</span>
                {!row.existing && (
                  <div className="line">
                    <span>MYR {(limits.costs[row.id] / 100).toFixed(2)}</span>
                    <button
                      onClick={() =>
                        change({
                          ...choices,
                          locked: locked
                            ? choices.locked.filter((s) => s.id !== row.id)
                            : [...choices.locked, row],
                        })
                      }
                    >
                      {locked ? "Unlock" : "Lock"}
                    </button>
                    <button
                      disabled={locked}
                      onClick={() =>
                        change({
                          ...choices,
                          dismissed: [...choices.dismissed, row.id],
                        })
                      }
                    >
                      Dismiss
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {selected ? (
        <Review board={board} account={selected} now={now} />
      ) : (
        <p>Filter to one account to compare manual and assisted weeks.</p>
      )}
    </>
  );
}
