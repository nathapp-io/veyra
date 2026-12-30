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
