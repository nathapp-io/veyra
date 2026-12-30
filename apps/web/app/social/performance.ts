import type { Account, Delivery, Measurement } from "@veyra/contracts";

// Malaysia has a fixed UTC+8 offset. Derive the publication week independently
// of the browser's time zone and the day the operator entered the totals.
export function monday(at: string) {
  const day = new Date(Date.parse(at) + 8 * 3600000);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}
function exclusion(m?: Measurement) {
  if (!m) return "Missing measurement";
  if (!m.details || !m.capturedAt) return "Legacy or unattributed";
  if (m.details.promotion !== "Organic")
    return m.details.promotion === "Paid"
      ? "Paid promotion"
      : "Unknown promotion";
  if (m.details.format === "Unknown") return "Unknown format";
  if (m.details.definition === "Unknown")
    return "Unknown interaction definition";
  if (!m.views) return "Zero views";
  return null;
}
function median(numbers: number[]) {
  const values = [...numbers].sort((a, b) => a - b);
  return (
    (values[Math.floor((values.length - 1) / 2)] +
      values[Math.floor(values.length / 2)]) /
    2
  );
}
export function performanceReport(
  accounts: Account[],
  posts: Delivery[],
  hours: 24 | 168,
  week: string,
) {
  const rows = accounts.map((a) => {
    const records = posts
      .filter(
        (p) =>
          p.account === a.id &&
          p.state === "recorded" &&
          (!week || monday(p.at) === week),
      )
      .map((p) => {
        const measurement = p.metrics.find((m) => m.hours === hours);
        return {
          variant: p.id,
          plan: p.plan,
          title: p.title,
          source: p.source,
          url: p.url,
          published: p.at,
          measurement,
          excluded: exclusion(measurement),
        };
      });
    type RecordRow = (typeof records)[number];
    const sets = new Map<string, RecordRow[]>();
    for (const r of records) {
      if (r.excluded) continue;
      const d = r.measurement!.details!;
      const key = d.format + " · " + d.definition;
      if (!sets.has(key)) sets.set(key, []);
      sets.get(key)!.push(r);
    }
    const groups = Array.from(sets, ([name, items]) => {
      const rates = items.map((r) => {
        const m = r.measurement!;
        return {
          variant: r.variant,
          hook: m.details!.hook,
          rate: (100 * m.interactions) / m.views,
        };
      });
      const hooks = ["Question", "Statement"].map((hook) => {
        const sample = rates.filter((r) => r.hook === hook);
        return {
          hook,
          n: sample.length,
          median: sample.length ? median(sample.map((r) => r.rate)) : null,
        };
      });
      const [q, s] = hooks;
      let suggestion: string | undefined;
      if (q.n >= 3 && s.n >= 3 && q.median !== s.median) {
        const lead = q.median! > s.median! ? "a question" : "a statement";
        suggestion =
          "Try opening with " +
          lead +
          " on the next comparable post. Alternate openings on similar topics to test the difference. These observations cannot establish cause.";
      }
      return {
        name,
        views: items.reduce((sum, item) => sum + item.measurement!.views, 0),
        interactions: items.reduce(
          (sum, item) => sum + item.measurement!.interactions,
          0,
        ),
        rates,
        hooks,
        suggestion,
        median: median(rates.map((r) => r.rate)),
      };
    });
    return {
      account: a.id,
      brand: a.brand,
      network: a.network,
      language: a.language,
      name: a.name,
      records,
      groups,
    };
  });
  return {
    version: 1,
    week: week || "all",
    timezone: "Asia/Kuala_Lumpur",
    hours,
    rows,
  };
}

const day = 86_400_000;
const minimum = 3;
type Opening = "Question" | "Statement";
type Sample = {
  hook: Opening;
  rate: number;
  completion?: number;
  post: Delivery;
};
type Cohort = {
  account: Account;
  format: string;
  definition: string;
  history: Sample[];
  review: Sample[];
};

// Removing either extreme gives the bounds of all single-post omissions.
function summarize(rows: Sample[], hook: Opening) {
  const sample = rows
    .filter((r) => r.hook === hook)
    .sort((a, b) => a.rate - b.rate || a.post.id.localeCompare(b.post.id));
  const n = sample.length;
  if (n < minimum) return { hook, n };
  const rates = sample.map((r) => r.rate);
  const center = median(rates);
  const linked = sample.filter((r) => r.post.url);
  const example = (linked.length ? linked : sample).reduce((best, row) =>
    Math.abs(row.rate - center) < Math.abs(best.rate - center) ? row : best,
  ).post;
  const completion = sample.flatMap((r) =>
    r.completion === undefined ? [] : [r.completion],
  );
  return {
    hook,
    n,
    median: center,
    range: [rates[0], rates[n - 1]],
    low: median(rates.slice(0, -1)),
    high: median(rates.slice(1)),
    example: { title: example.title, url: example.url },
    completion:
      completion.length >= minimum
        ? { n: completion.length, median: median(completion) }
        : undefined,
  };
}
function compare(rows: Sample[]) {
  const q = summarize(rows, "Question"),
    s = summarize(rows, "Statement");
  const samples = [q, s];
  if (q.median === undefined || s.median === undefined)
    return { samples, reason: "sparse" as const };
  const round = (n: number) => Number(n.toFixed(2));
  const diff = round(q.median) - round(s.median);
  if (!diff) return { samples, reason: "tied" as const };
  const [first, second] = diff > 0 ? [q, s] : [s, q];
  if (
    round(first.low!) <= round(second.median!) ||
    round(second.high!) >= round(first.median!)
  )
    return { samples, reason: "sensitive" as const };
  const tradeoff = !!(
    first.completion &&
    second.completion &&
    first.completion.median < second.completion.median
  );
  return { samples, lead: first.hook, tradeoff };
}

export function weeklyBrief(
  accounts: Account[],
  posts: Delivery[],
  hours: 24 | 168,
  week: string,
  now: number,
) {
  const start = Date.parse(week + "T00:00:00+08:00");
  const from = start - 28 * day,
    end = start + 7 * day;
  const ready = end + hours * 3600000;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const groups = new Map<string, Cohort>();
  const exclusions = new Map<string, number>();
  const skip = (reason: string) =>
    exclusions.set(reason, (exclusions.get(reason) ?? 0) + 1);
  let considered = 0,
    used = 0;
  for (const post of posts) {
    const account = byId.get(post.account);
    const at = Date.parse(post.at);
    if (!account || post.state !== "recorded" || at < from || at >= end)
      continue;
    const prior = at < start;
    if (prior) considered++;
    const m = post.metrics.find((m) => m.hours === hours);
    const reason = exclusion(m);
    if (!m?.capturedAt || !m.details || reason) {
      if (prior) skip(reason ?? "Missing measurement");
      continue;
    }
    const captured = Date.parse(m.capturedAt);
    if (
      !Number.isFinite(captured) ||
      captured > now ||
      captured < at + hours * 3600000
    ) {
      if (prior) skip("Outside the measurement window");
      continue;
    }
    if (prior && captured >= start) {
      skip("Saved after the cutoff");
      continue;
    }
    const { format, definition, hook, completionPercent } = m.details;
    if (hook !== "Question" && hook !== "Statement") {
      if (prior) skip("Other or unknown opening");
      continue;
    }
    const key = JSON.stringify([account.id, format, definition]);
    let group = groups.get(key);
    if (!group) {
      group = { account, format, definition, history: [], review: [] };
      groups.set(key, group);
    }
    if (prior) used++;
    (prior ? group.history : group.review).push({
      hook,
      rate: (100 * m.interactions) / m.views,
      completion: completionPercent,
      post,
    });
  }
  const cards = Array.from(groups.values())
    .filter((g) => g.history.length)
    .map((g) => {
      const original = compare(g.history);
      const later =
        now >= ready && original.lead ? compare(g.review) : undefined;
      const state = !original.lead
        ? "skipped"
        : now < ready
          ? "pending"
          : later?.reason === "sparse"
            ? "insufficient"
            : !later?.lead
              ? "inconclusive"
              : later.lead === original.lead
                ? "repeated"
                : "reversed";
      return {
        account: g.account,
        format: g.format,
        definition: g.definition,
        ...original,
        review: { state, samples: later?.samples },
      };
    });
  return {
    week,
    from: monday(new Date(from).toISOString()),
    hours,
    ready,
    considered,
    exclusions: Array.from(exclusions, ([reason, count]) => ({
      reason,
      count,
    })),
    used,
    cards,
  };
}
type BriefCard = ReturnType<typeof weeklyBrief>["cards"][number];
export function editorialPrompt(card: BriefCard, hours: 24 | 168) {
  if (!card.lead) return;
  // Explicit allowlist. Exclude titles, links, identities, free text and review outcomes.
  const evidence = card.samples.map(
    ({ hook, n, median, range, completion }) => ({
      hook,
      n,
      median,
      range,
      completion,
    }),
  );
  return [
    "Draft a short weekly editorial brief for one " +
      card.account.network +
      " account. Propose a matched pair of openings on the same topic, one question and one statement, and a way to assess the test. Keep timing and format comparable.",
    "Use only these organic " +
      card.format +
      " observations over the previous four publication weeks. Each post covers its first " +
      hours +
      " hours. Rates are " +
      card.definition +
      " per 100 views. Ranges are observed minima and maxima. Completion is a percentage of video views that reached the end.",
    "Report sample sizes and uncertainty. Avoid causal claims, invented examples and guarantees. The higher interaction median was " +
      card.lead +
      ".",
    card.tradeoff
      ? "Video completion favored the other opening. Explain the trade-off and track both measures."
      : "Mention completion only where measured.",
    JSON.stringify(evidence),
  ].join("\n");
}
