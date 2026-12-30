import { useState } from "react";
import type {
  Account,
  Delivery,
  Experiment,
  ExperimentPlan,
  ExperimentReading,
  ExperimentResult,
  SocialView,
} from "@veyra/contracts";
import { form, label, local, value, type Save } from "./shared";

const hourLabel = (hour: number) => String(hour).padStart(2, "0") + ":00";
const stamp = (at: string) => local(at).replace("T", " ");
const number = (n?: number) =>
  n === undefined ? "—" : String(Number(n.toFixed(2)));
function Hour({
  name,
  title,
  initial,
}: {
  name: string;
  title: string;
  initial: number;
}) {
  return (
    <label>
      {title}
      <select name={name} defaultValue={initial}>
        {Array.from({ length: 24 }, (_, h) => (
          <option key={h} value={h}>
            {hourLabel(h)}–{hourLabel(h).slice(0, 2)}:59
          </option>
        ))}
      </select>
    </label>
  );
}
function PlanForm({
  accounts,
  save,
  close,
}: {
  accounts: Account[];
  save: Save;
  close: () => void;
}) {
  const [timing, setTiming] = useState(false);
  const [video, setVideo] = useState(false);
  const [outcome, setOutcome] = useState<ExperimentPlan["outcome"]>("Views");
  return (
    <form
      className="box"
      onSubmit={form((f) => {
        const plan: ExperimentPlan = {
          name: value(f, "name").trim(),
          account: value(f, "account"),
          format: video ? "Video" : "Post",
          variable: timing ? "hour" : "hook",
          baselineHook: value(f, "hook") as ExperimentPlan["baselineHook"],
          baselineHour: Number(value(f, "hour")),
          ...(timing ? { testHour: Number(value(f, "testHour")) } : {}),
          outcome,
          ...(outcome === "Interactions per 100 views"
            ? {
                definition: value(
                  f,
                  "definition",
                ) as ExperimentPlan["definition"],
              }
            : {}),
          hours: Number(value(f, "hours")) as 24 | 168,
          target: Number(value(f, "target")),
        };
        save({ op: "startExperiment", plan }, close);
      })}
    >
      <h3>Choose one change</h3>
      <div className="grid">
        <label>
          Experiment name
          <input
            required
            name="name"
            maxLength={120}
            placeholder="e.g. Opening questions for garden tips"
          />
        </label>
        <label>
          Experiment account
          <select required name="account">
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.brand} · {label(a)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="line">
        <label>
          Variable
          <select onChange={(e) => setTiming(e.target.value === "hour")}>
            <option value="hook">Opening hook</option>
            <option value="hour">Posting hour</option>
          </select>
        </label>
        <label>
          Content format
          <select
            onChange={(e) => {
              const v = e.target.value === "Video";
              setVideo(v);
              if (!v && outcome === "Video completion") setOutcome("Views");
            }}
          >
            <option>Post</option>
            <option>Video</option>
          </select>
        </label>
        <label>
          {timing ? "Fixed opening" : "Baseline opening"}
          <select name="hook">
            <option>Statement</option>
            <option>Question</option>
          </select>
        </label>
        <Hour
          name="hour"
          title={timing ? "Baseline hour (MYT)" : "Fixed hour (MYT)"}
          initial={9}
        />
        {timing && (
          <Hour name="testHour" title="Test hour (MYT)" initial={18} />
        )}
      </div>
      <p>
        {timing
          ? "Keep the same opening style and choose two different hours."
          : "The test uses the opposite opening style in the same hour."}{" "}
        Use organic posts on similar topics and alternate which condition goes
        first.
      </p>
      <div className="line">
        <label>
          Primary outcome
          <select
            value={outcome}
            onChange={(e) =>
              setOutcome(e.target.value as ExperimentPlan["outcome"])
            }
          >
            <option>Views</option>
            <option>Interactions per 100 views</option>
            {video && <option>Video completion</option>}
          </select>
        </label>
        {outcome === "Interactions per 100 views" && (
          <label>
            Count as interactions
            <select name="definition">
              <option>Likes and comments</option>
              <option>All interactions</option>
            </select>
          </label>
        )}
        <label>
          Measure after
          <select name="hours">
            <option value="24">24 hours</option>
            <option value="168">7 days</option>
          </select>
        </label>
        <label>
          Target pairs
          <input
            type="number"
            name="target"
            min={3}
            max={12}
            required
            defaultValue={3}
          />
        </label>
      </div>
      <p>
        Saving locks the plan. Each pair needs two different future reminders,
        one per condition. You can add pairs later. No posts are created or
        sent.
      </p>
      <div className="line">
        <button className="primary">Lock plan</button>
        <button type="button" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}
function condition(p: ExperimentPlan, test: boolean) {
  const hour = test && p.variable === "hour" ? p.testHour! : p.baselineHour;
  const hook =
    test && p.variable === "hook"
      ? p.baselineHook === "Question"
        ? "Statement"
        : "Question"
      : p.baselineHook;
  return hook + " · " + hourLabel(hour) + " MYT";
}
export function assignmentLabels(experiments: Experiment[] = []) {
  const labels = new Map<string, string>();
  for (const { plan, cycles, stopped } of experiments) {
    if (stopped) continue;
    for (const [i, cycle] of cycles.entries()) {
      for (const side of ["baseline", "test"] as const) {
        labels.set(
          cycle[side].post,
          [
            plan.name,
            "Pair " + (i + 1) + " " + side,
            condition(plan, side === "test"),
            "Organic " + plan.format,
            plan.outcome,
            plan.definition,
            plan.hours + "h",
          ]
            .filter(Boolean)
            .join(" · "),
        );
      }
    }
  }
  return labels;
}
function Enroll({
  item,
  available,
  save,
}: {
  item: Experiment;
  available: Delivery[];
  save: Save;
}) {
  const p = item.plan,
    last = item.cycles.at(-1);
  const after = last
    ? [last.baseline.at, last.test.at].sort()[1]
    : item.createdAt;
  const eligible = available.filter(
    (post) =>
      post.account === p.account &&
      post.at > after &&
      (!post.source || post.source.kind === p.format),
  );
  const choices = (hour: number) =>
    eligible.filter((post) => Number(local(post.at).slice(11, 13)) === hour);
  const baseline = choices(p.baselineHour),
    test = choices(p.testHour ?? p.baselineHour);
  if (
    !baseline.length ||
    !test.length ||
    (p.variable === "hook" && baseline.length < 2)
  )
    return (
      <p>
        Schedule two distinct {p.format} reminders after the previous pair in
        the planned MYT hours. Use New post or Posts. Refresh to check for
        eligible reminders before approving delivery.
      </p>
    );
  return (
    <form
      className="comparison"
      onSubmit={form((f) =>
        save({
          op: "addCycle",
          id: item.id,
          baseline: value(f, "baseline"),
          test: value(f, "test"),
        }),
      )}
    >
      <b>Register pair {item.cycles.length + 1}</b>
      <div className="grid">
        {(["baseline", "test"] as const).map((side) => (
          <label key={side}>
            {side === "test" ? "Test reminder" : "Baseline reminder"}
            <select name={side} required defaultValue="">
              <option value="">Choose a reminder</option>
              {(side === "test" ? test : baseline).map((post) => (
                <option key={post.id} value={post.id}>
                  {stamp(post.at)} · {post.title} · {post.text.slice(0, 48)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <p>
        Assignments are permanent. Keep the copy distinct. Registering never
        changes the delivery queue.
      </p>
      <button>Register pair</button>
    </form>
  );
}
function Reading({
  name,
  post,
  reading,
}: {
  name: string;
  post: Delivery;
  reading: ExperimentReading;
}) {
  return (
    <div className="hook-sample">
      <b>
        {name} · {post.title}
      </b>
      <span>{stamp(post.at)} MYT</span>
      {reading.value !== undefined ? (
        <strong>{number(reading.value)}</strong>
      ) : (
        <span>{reading.reason}</span>
      )}
      {post.url && (
        <a target="_blank" rel="noreferrer" href={post.url}>
          View receipt ↗
        </a>
      )}
    </div>
  );
}
function Progress({
  item,
  report,
  posts,
  available,
  save,
  account,
}: {
  item: Experiment;
  report: ExperimentResult;
  posts: Map<string, Delivery>;
  available: Delivery[];
  save: Save;
  account: Account;
}) {
  const { plan: p, id, cycles } = item;
  const finished = report.measured === p.target;
  return (
    <article className="box">
      <div className="line">
        <h3>{p.name}</h3>
        <span className="pill">{report.state}</span>
      </div>
      <span>
        {account.brand} · {label(account)} · {p.format} ·{" "}
        {stamp(item.createdAt)} MYT
      </span>
      <b>
        {p.outcome}
        {p.outcome === "Video completion" ? " (%)" : ""} ·{" "}
        {p.hours === 24 ? "24 hours" : "7 days"}
        {p.definition && " · " + p.definition}
      </b>
      <div className="hook-pair">
        {["Baseline", "Test"].map((side, i) => (
          <div key={side} className="hook-sample">
            <b>
              {side} · {condition(p, !!i)}
            </b>
            <strong>
              {number(i ? report.testMedian : report.baselineMedian)}
            </strong>
            <span>Median across measured pairs</span>
          </div>
        ))}
      </div>
      <p>
        {cycles.length} of {p.target} pairs assigned · {report.measured}{" "}
        measured · Median paired change {number(report.medianDifference)}
        {p.outcome === "Video completion" ? " percentage points" : ""}
      </p>
      <p>{report.reason}</p>
      {cycles.map((cycle, i) => {
        const score = report.cycles[i];
        return (
          <details className="cycle" key={cycle.baseline.post}>
            <summary>
              Pair {i + 1} ·{" "}
              {score.difference === undefined
                ? "Review status"
                : "Test minus baseline " + number(score.difference)}
              {cycle.notes.length ? " · Confounder noted" : ""}
            </summary>
            <div className="hook-pair">
              <Reading
                name="Baseline"
                reading={score.baseline}
                post={posts.get(cycle.baseline.post)!}
              />
              <Reading
                name="Test"
                reading={score.test}
                post={posts.get(cycle.test.post)!}
              />
            </div>
            {cycle.notes.map((n, j) => (
              <p key={j}>
                {stamp(n.at)} MYT · {n.text}
              </p>
            ))}
            {!item.stopped && (
              <form
                className="line"
                key={cycle.notes.length}
                onSubmit={form((f) =>
                  save({
                    op: "noteCycle",
                    id,
                    cycle: i,
                    text: value(f, "note"),
                  }),
                )}
              >
                <label>
                  Confounder
                  <input
                    name="note"
                    required
                    maxLength={500}
                    placeholder="e.g. Holiday or promotion"
                  />
                </label>
                <button
                  onClick={(e) => {
                    if (
                      !confirm(
                        "Save this permanent note and mark the experiment inconclusive?",
                      )
                    )
                      e.preventDefault();
                  }}
                >
                  Log confounder
                </button>
              </form>
            )}
          </details>
        );
      })}
      {!item.stopped && cycles.length < p.target && !account.paused && (
        <Enroll
          key={cycles.length}
          item={item}
          available={available}
          save={save}
        />
      )}
      {!item.stopped && !finished && (
        <details>
          <summary>Stop experiment</summary>
          <form
            className="line"
            onSubmit={form((f) => {
              if (
                confirm(
                  "Stop this experiment as inconclusive? Delivery schedules stay unchanged.",
                )
              )
                save({ op: "stopExperiment", id, reason: value(f, "reason") });
            })}
          >
            <label>
              Reason for stopping
              <input name="reason" maxLength={500} required />
            </label>
            <button>Stop experiment</button>
          </form>
        </details>
      )}
    </article>
  );
}
export function Experiments({
  board,
  accounts,
  now,
  save,
}: {
  board: SocialView;
  accounts: Account[];
  now: number;
  save: Save;
}) {
  const [creating, create] = useState(false);
  const visible = new Map(accounts.map((a) => [a.id, a]));
  const active = accounts.filter((a) => !a.paused);
  const experiments = board.experiments ?? [];
  const used = new Set(
    experiments.flatMap((e) =>
      e.cycles.flatMap((c) => [c.baseline.post, c.test.post]),
    ),
  );
  const posts = new Map(board.posts.map((p) => [p.id, p]));
  const available = board.posts
    .filter(
      (p) =>
        !used.has(p.id) &&
        p.state === "scheduled" &&
        !p.dispatch &&
        !board.stale.includes(p.id) &&
        Date.parse(p.at) > now,
    )
    .sort((a, b) => a.at.localeCompare(b.at));
  const results = new Map(board.results?.map((r) => [r.id, r]));
  return (
    <section className="experiments">
      <div className="line title">
        <h2>Experiments</h2>
        <button
          className="primary"
          disabled={!active.length || creating}
          onClick={() => create(true)}
        >
          New experiment
        </button>
      </div>
      <p>
        Compare one change over several pairs. Register both reminders before
        publishing, then record receipts and enter the matching organic
        measurements in Analytics. Log any outside influences on each pair.
      </p>
      {!active.length && <p>Choose an active account to start.</p>}
      {creating && active.length > 0 && (
        <PlanForm accounts={active} save={save} close={() => create(false)} />
      )}
      {experiments.map((item) => {
        const account = visible.get(item.plan.account),
          report = results.get(item.id);
        return account && report ? (
          <Progress
            key={item.id}
            item={item}
            account={account}
            report={report}
            posts={posts}
            available={available}
            save={save}
          />
        ) : null;
      })}
    </section>
  );
}
