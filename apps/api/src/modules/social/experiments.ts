import { createHash, randomUUID } from "node:crypto";
import type {
  Delivery,
  Experiment,
  ExperimentPlan,
  ExperimentReading,
  ExperimentResult,
  ExperimentSlot,
  SocialBoard,
  SocialChange,
} from "@veyra/contracts";
import { InvalidPlan } from "./ideas";

function check(
  ok: unknown,
  message = "Check the experiment settings.",
): asserts ok {
  if (!ok) throw new InvalidPlan(message);
}
function shape(value: object, keys: string) {
  check(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => keys.split(" ").includes(k)),
  );
}
function text(value: string, max = 500) {
  check(
    typeof value === "string" &&
      value.trim() &&
      value.length <= max &&
      !value.includes("\0") &&
      value.isWellFormed(),
  );
  return value.trim();
}
function date(value: string) {
  check(
    typeof value === "string" &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value,
  );
  return value;
}
function hour(h: number) {
  return Number.isInteger(h) && h >= 0 && h < 24;
}
function myt(at: string) {
  return new Date(Date.parse(at) + 8 * 3600000).getUTCHours();
}
function copyHash(p: Delivery) {
  const normalized = p.text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/https?:\/\/\S+/gu, "")
    .replace(/[^\p{L}\p{M}\p{N}]/gu, "");
  if (!normalized) return "";
  return createHash("sha256").update(normalized).digest("hex");
}
function validatePlan(p: ExperimentPlan) {
  shape(
    p,
    "name account format variable baselineHook baselineHour testHour outcome definition hours target",
  );
  text(p.name, 120);
  check(
    ["Post", "Video"].includes(p.format) &&
      [24, 168].includes(p.hours) &&
      ["Question", "Statement"].includes(p.baselineHook),
  );
  check(
    Number.isInteger(p.target) && p.target >= 3 && p.target <= 12,
    "Choose 3 to 12 pairs per experiment.",
  );
  check(
    hour(p.baselineHour) &&
      (p.variable === "hook"
        ? p.testHour === undefined
        : p.variable === "hour" &&
          p.testHour !== undefined &&
          hour(p.testHour) &&
          p.baselineHour !== p.testHour),
    "Vary only the opening or the MYT hour.",
  );
  check(
    ["Views", "Interactions per 100 views", "Video completion"].includes(
      p.outcome,
    ),
  );
  check(
    p.outcome !== "Video completion" || p.format === "Video",
    "Completion requires video posts.",
  );
  check(
    p.outcome === "Interactions per 100 views"
      ? p.definition === "All interactions" ||
          p.definition === "Likes and comments"
      : p.definition === undefined,
  );
}
function expectedHour(p: ExperimentPlan, test: boolean) {
  return test && p.variable === "hour" ? p.testHour! : p.baselineHour;
}

// Also used for portable recovery. A paused or edited post remains linked
// so the original assignment can be audited and cannot be silently replaced.
export function validateExperiments(board: SocialBoard) {
  if (board.experiments === undefined) return;
  check(Array.isArray(board.experiments));
  const seen = new Set<string>(),
    assigned = new Set<string>();
  const posts = new Map(board.posts.map((p) => [p.id, p]));
  for (const e of board.experiments) {
    shape(e, "id createdAt plan cycles stopped");
    check(!seen.has(text(e.id, 64)));
    seen.add(e.id);
    validatePlan(e.plan);
    check(board.accounts.some((a) => a.id === e.plan.account));
    check(Array.isArray(e.cycles) && e.cycles.length <= e.plan.target);
    const hashes = new Set<string>();
    const start = date(e.createdAt);
    let previous = start;
    for (const c of e.cycles) {
      shape(c, "registeredAt baseline test notes");
      check(date(c.registeredAt) >= start);
      for (const s of [c.baseline, c.test]) {
        shape(s, "post at copyHash");
        const post = posts.get(s.post);
        check(
          post &&
            post.account === e.plan.account &&
            !post.imported &&
            !assigned.has(s.post),
          "Each reminder can be assigned only once.",
        );
        assigned.add(s.post);
        check(
          typeof s.copyHash === "string" &&
            /^[a-f0-9]{64}$/.test(s.copyHash) &&
            !hashes.has(s.copyHash),
          "Use distinct copy for every post in this experiment.",
        );
        hashes.add(s.copyHash);
        check(
          date(s.at) > c.registeredAt &&
            s.at > previous &&
            myt(s.at) === expectedHour(e.plan, s === c.test),
          "Choose the planned hours after the previous pair.",
        );
      }
      check(c.baseline.at !== c.test.at);
      previous = c.baseline.at > c.test.at ? c.baseline.at : c.test.at;
      check(Array.isArray(c.notes));
      for (const n of c.notes) {
        shape(n, "at text");
        check(date(n.at) >= c.registeredAt);
        text(n.text);
      }
    }
    if (e.stopped !== undefined) {
      shape(e.stopped, "at reason");
      check(date(e.stopped.at) >= start);
      text(e.stopped.reason);
    }
  }
}

type Action = Extract<
  SocialChange,
  { op: "startExperiment" | "addCycle" | "noteCycle" | "stopExperiment" }
>;
export function updateExperiment(
  b: SocialBoard,
  c: Action,
  now: string,
  stale: string[],
) {
  if (c.op === "startExperiment") {
    validatePlan(c.plan);
    check(
      b.accounts.some((a) => a.id === c.plan.account && !a.paused),
      "Select an active account.",
    );
    (b.experiments ??= []).unshift({
      id: randomUUID(),
      createdAt: now,
      plan: structuredClone(c.plan),
      cycles: [],
    });
    return;
  }
  const e = b.experiments?.find((item) => item.id === c.id);
  check(e && !e.stopped, "Select an open experiment.");
  if (c.op === "noteCycle") {
    check(Number.isInteger(c.cycle) && e.cycles[c.cycle]);
    e.cycles[c.cycle].notes.push({ at: now, text: text(c.text) });
    return;
  }
  if (c.op === "stopExperiment") {
    check(
      result(e, new Map(b.posts.map((p) => [p.id, p]))).measured <
        e.plan.target,
      "The target has already been measured. Add a note for any confounder.",
    );
    e.stopped = { at: now, reason: text(c.reason) };
    return;
  }
  check(e.cycles.length < e.plan.target, "The target is already assigned.");
  check(
    b.accounts.some((a) => a.id === e.plan.account && !a.paused),
    "Account paused.",
  );
  const plan = e.plan;
  function slot(id: string): ExperimentSlot {
    const p = b.posts.find((p) => p.id === id);
    check(
      p &&
        p.account === plan.account &&
        p.state === "scheduled" &&
        p.at > now &&
        !stale.includes(id) &&
        !p.metrics.length &&
        !p.imported &&
        !p.dispatch,
      "Select future reminders for this account before approving any delivery.",
    );
    check(
      !p.source || p.source.kind === plan.format,
      "Use the same format throughout.",
    );
    return { post: id, at: p.at, copyHash: copyHash(p) };
  }
  e.cycles.push({
    registeredAt: now,
    baseline: slot(c.baseline),
    test: slot(c.test),
    notes: [],
  });
  validateExperiments(b);
}

function invalid(reason: string): ExperimentReading {
  return { invalid: true, reason };
}
function reading(
  p: Delivery | undefined,
  s: ExperimentSlot,
  plan: ExperimentPlan,
  test: boolean,
): ExperimentReading {
  if (!p || p.account !== plan.account || p.state === "cancelled")
    return invalid("Missing or cancelled post");
  if (p.state !== "recorded")
    return {
      reason:
        p.state === "scheduled"
          ? "Awaiting receipt"
          : "Review paused or edited post",
    };
  if (p.at.slice(0, 13) !== s.at.slice(0, 13))
    return invalid("Outside the assigned hour");
  if (copyHash(p) !== s.copyHash) return invalid("Copy changed");
  const m = p.metrics.find((m) => m.hours === plan.hours);
  if (!m) return { reason: "Awaiting " + plan.hours + "h measurement" };
  const d = m.details;
  const hook =
    test && plan.variable === "hook"
      ? plan.baselineHook === "Question"
        ? "Statement"
        : "Question"
      : plan.baselineHook;
  if (
    !d ||
    d.format !== plan.format ||
    d.hook !== hook ||
    d.promotion !== "Organic"
  )
    return invalid("Check format, opening and organic status");
  if (
    !m.capturedAt ||
    Date.parse(m.capturedAt) < Date.parse(p.at) + plan.hours * 3600000
  )
    return invalid("Incomplete measurement window");
  if (plan.outcome === "Views") return { value: m.views };
  if (!m.views) return invalid("No views for a rate");
  if (plan.outcome === "Video completion")
    return d.completionPercent === undefined
      ? invalid("Missing completion")
      : { value: d.completionPercent };
  return d.definition === plan.definition
    ? { value: (100 * m.interactions) / m.views }
    : invalid("Different interaction definition");
}
function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return (
    (sorted[Math.floor(sorted.length / 2)] +
      sorted[Math.floor((sorted.length - 1) / 2)]) /
    2
  );
}

function result(e: Experiment, posts: Map<string, Delivery>): ExperimentResult {
  const cycles = e.cycles.map((c) => {
    const baseline = reading(
      posts.get(c.baseline.post),
      c.baseline,
      e.plan,
      false,
    );
    const test = reading(posts.get(c.test.post), c.test, e.plan, true);
    const difference =
      baseline.value !== undefined && test.value !== undefined
        ? Number((test.value - baseline.value).toFixed(2))
        : undefined;
    return { baseline, test, difference };
  });
  const complete = cycles.filter((c) => c.difference !== undefined);
  const report: ExperimentResult = {
    id: e.id,
    state: "Inconclusive",
    reason: "",
    cycles,
    measured: complete.length,
  };
  if (complete.length) {
    report.baselineMedian = median(complete.map((c) => c.baseline.value!));
    report.testMedian = median(complete.map((c) => c.test.value!));
    report.medianDifference = median(complete.map((c) => c.difference!));
  }
  if (e.stopped) report.reason = "Stopped · " + e.stopped.reason;
  else if (e.cycles.some((c) => c.notes.length))
    report.reason = "A recorded confounder limits comparison.";
  else if (cycles.some((c) => c.baseline.invalid || c.test.invalid))
    report.reason = "A pair did not meet the plan.";
  else if (complete.length < e.plan.target) {
    report.state = "Collecting";
    report.reason = "Waiting for the full target.";
  } else if (
    complete.every((c) => c.difference! > 0) ||
    complete.every((c) => c.difference! < 0)
  ) {
    report.state =
      complete[0].difference! > 0 ? "Test higher" : "Baseline higher";
    report.reason =
      "All pairs agreed. This observation does not establish cause.";
  } else report.reason = "Tied or mixed pair results.";
  return report;
}
export function experimentResults(board: SocialBoard) {
  const posts = new Map(board.posts.map((p) => [p.id, p]));
  return board.experiments?.map((e) => result(e, posts));
}
