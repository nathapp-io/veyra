import type { Account, Delivery, SocialView } from "@veyra/contracts";
import type { weeklyBrief } from "./performance";

type Cards = ReturnType<typeof weeklyBrief>["cards"];
const day = 86400000;
export interface Slot {
  id: string;
  at: string;
  reason: string;
}
export interface Choices {
  locked: Slot[];
  dismissed: string[];
}
export interface Limits {
  week: string;
  brand: string;
  account: string;
  budget: number;
  frequency: number;
  hour: number;
  costs: Record<string, number>;
}

export function candidates(b: SocialView, brand: string, account: string) {
  const active = new Set(
    b.accounts
      .filter(
        (a) => a.brand === brand && !a.paused && (!account || a.id === account),
      )
      .map((a) => a.id),
  );
  const assigned = new Set(
    b.experiments?.flatMap((e) =>
      e.cycles.flatMap((c) => [c.baseline.post, c.test.post]),
    ),
  );
  const stale = new Set(b.stale);
  return b.posts.filter(
    (p) =>
      active.has(p.account) &&
      p.state === "draft" &&
      (!p.production || !!p.production.cut) &&
      !p.imported &&
      !p.dispatch &&
      !stale.has(p.id) &&
      !assigned.has(p.id),
  );
}

function evidence(b: SocialView, p: Delivery, cards: Cards, hour: number) {
  const format = p.source?.kind ?? "Post";
  const hook = p.text
    .trim()
    .split(/\n|[.!。]/u)[0]
    .match(/[?？]/u)
    ? "Question"
    : "Statement";
  const card = cards.find(
    (c) =>
      c.account.id === p.account &&
      c.format === format &&
      c.definition === "All interactions" &&
      c.lead &&
      !c.tradeoff,
  );
  const matches =
    b.experiments?.filter((e) => {
      const plan = e.plan;
      return (
        plan.account === p.account &&
        plan.format === format &&
        plan.hours === 24 &&
        plan.variable === "hour" &&
        plan.baselineHook === hook &&
        plan.outcome === "Interactions per 100 views" &&
        plan.definition === "All interactions" &&
        !e.stopped
      );
    }) ?? [];
  const hours = new Set<number>();
  for (const e of matches) {
    const result = b.results?.find((r) => r.id === e.id);
    if (result?.state === "Test higher" && e.plan.testHour !== undefined)
      hours.add(e.plan.testHour);
    if (result?.state === "Baseline higher") hours.add(e.plan.baselineHour);
  }
  const preferred = hours.size === 1 ? [...hours][0] : hour;
  return {
    hour: preferred,
    boost: card?.lead === hook,
    reason: [
      hours.size === 1
        ? "Timing experiment · " + hook
        : hours.size > 1
          ? "Conflicting experiments · default hour"
          : "Default hour",
      card?.lead === hook
        ? "Weekly brief favors this opening (" +
          card.samples.map((s) => s.n).join(" vs ") +
          ")"
        : "",
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

export function propose(
  b: SocialView,
  l: Limits,
  choices: Choices,
  cards: Cards,
  now: number,
) {
  const start = Date.parse(l.week + "T00:00:00+08:00");
  if (
    !Number.isFinite(start) ||
    new Date(start + 8 * 3600000).getUTCDay() !== 1 ||
    start <= now ||
    !Number.isSafeInteger(l.budget) ||
    l.budget < 0 ||
    !Number.isInteger(l.frequency) ||
    l.frequency < 1 ||
    l.frequency > 7 ||
    !Number.isInteger(l.hour) ||
    l.hour < 0 ||
    l.hour > 23
  )
    throw Error("Choose a future Monday and valid limits.");
  const drafts = candidates(b, l.brand, l.account);
  const accounts = new Set(
    b.accounts
      .filter((a) => a.brand === l.brand && (!l.account || a.id === l.account))
      .map((a) => a.id),
  );
  const proposed = new Map<string, number>();
  const used = new Set<string>();
  const occupied = new Map<string, Set<number>>();
  const counts = new Map<string, number>();
  const slots: Slot[] = [];
  let spent = 0;
  function reserve(account: string, d: number) {
    const days = occupied.get(account) ?? new Set<number>();
    days.add(d);
    occupied.set(account, days);
    counts.set(account, (counts.get(account) ?? 0) + 1);
  }
  const existing = b.posts.filter(
    (p) =>
      accounts.has(p.account) &&
      (p.state === "scheduled" || p.state === "recorded") &&
      Date.parse(p.at) >= start &&
      Date.parse(p.at) < start + 7 * day,
  );
  for (const p of existing)
    reserve(p.account, Math.floor((Date.parse(p.at) - start) / day));
  const ranked = drafts
    .filter((p) => !choices.dismissed.includes(p.id))
    .map((p) => ({ p, ...evidence(b, p, cards, l.hour) }))
    .sort(
      (a, b) =>
        Number(b.boost) - Number(a.boost) || a.p.id.localeCompare(b.p.id),
    );
  function add(p: Delivery, slot: Slot) {
    const d = Math.floor((Date.parse(slot.at) - start) / day);
    const cost = l.costs[p.id];
    if (
      !Number.isSafeInteger(cost) ||
      cost < 0 ||
      cost > l.budget - spent ||
      !(d >= 0 && d < 7) ||
      occupied.get(p.account)?.has(d) ||
      (counts.get(p.account) ?? 0) >= l.frequency
    )
      return false;
    spent += cost;
    reserve(p.account, d);
    slots.push(slot);
    used.add(p.id);
    proposed.set(p.account, (proposed.get(p.account) ?? 0) + 1);
    return true;
  }
  for (const slot of choices.locked) {
    const item = ranked.find((i) => i.p.id === slot.id);
    if (!item || used.has(slot.id) || !add(item.p, slot))
      throw Error(
        "A locked suggestion no longer fits. Unlock it or adjust the limits.",
      );
  }
  // Rotate through accounts before allocating a second suggestion to any one.
  for (let round = 0; round < l.frequency; round++) {
    for (const account of accounts) {
      if ((proposed.get(account) ?? 0) > round) continue;
      const d = [0, 3, 5, 1, 4, 2, 6].find(
        (i) => !occupied.get(account)?.has(i),
      );
      if (d === undefined) continue;
      for (const item of ranked) {
        if (item.p.account !== account || used.has(item.p.id)) continue;
        if (
          add(item.p, {
            id: item.p.id,
            at: new Date(start + d * day + item.hour * 3600000).toISOString(),
            reason: item.reason,
          })
        )
          break;
      }
    }
  }
  return {
    slots: slots.sort((a, b) => a.at.localeCompare(b.at)),
    spent,
    existing,
  };
}

export function outcomes(
  posts: Delivery[],
  account: Account,
  week: string,
  format: string,
  now: number,
  definition = "All interactions",
) {
  const start = Date.parse(week + "T00:00:00+08:00");
  const rows = posts.filter(
    (p) =>
      p.account === account.id &&
      p.state === "recorded" &&
      Date.parse(p.at) >= start &&
      Date.parse(p.at) < start + 7 * day,
  );
  const data = rows.flatMap((p) => {
    const m = p.metrics.find((m) => m.hours === 24);
    const d = m?.details;
    if (
      !m?.capturedAt ||
      !(
        Date.parse(m.capturedAt) >= Date.parse(p.at) + day &&
        Date.parse(m.capturedAt) <= now
      ) ||
      d?.promotion !== "Organic" ||
      d.definition !== definition ||
      d.format !== format ||
      !m.views
    )
      return [];
    return [
      {
        cost: d.costSen,
        completion: d.completionPercent,
        interactions: m.interactions,
      },
    ];
  });
  const interactions = data.reduce((n, r) => n + r.interactions, 0);
  const cost =
    data.every((r) => r.cost !== undefined) && interactions
      ? data.reduce((n, r) => n + r.cost!, 0) / interactions
      : undefined;
  const retention =
    format === "Video" &&
    data.length &&
    data.every((r) => r.completion !== undefined)
      ? data.reduce((n, r) => n + r.completion!, 0) / data.length
      : undefined;
  return { n: data.length, total: rows.length, cost, retention };
}
