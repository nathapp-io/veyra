// This module operates solely on simulated data. No transport or credentials.
import type { Network } from "@veyra/contracts";
export const platforms: Network[] = ["instagram", "facebook", "tiktok", "x"];
export const hour = 3600000,
  day = 24 * hour;
export const start = Date.parse("2027-01-04T09:00:00+08:00");
export const localTime = (ms: number) =>
  new Date(ms + 8 * hour).toISOString().slice(0, 16);
export const toTime = (s: string) => Date.parse(s + ":00+08:00");
export type Scenario = "normal" | "throttle" | "fail";
export interface Channel {
  id: number;
  network: Network;
  name: string;
  paused: boolean;
  base: number;
}
export interface Post {
  id: number;
  account: number;
  copy: string;
  at: number;
  scenario: Scenario;
  attempts: number;
  state: "scheduled" | "retrying" | "failed" | "published" | "cancelled";
  published?: number;
  reply?: string;
  sample?: boolean;
  campaign?: string;
}
export interface Simulation {
  accounts: Channel[];
  posts: Post[];
  now: number;
}
export type Action =
  | { op: "add"; network: Network; name: string }
  | { op: "pause" | "cancel" | "retry"; id: number }
  | { op: "retryMany"; ids: number[] }
  | {
      op: "batch";
      accounts: number[];
      campaign: string;
      rows: { copy: string; at: number; scenario: Scenario }[];
    }
  | { op: "advance"; ms: number }
  | {
      op: "post";
      campaign?: string;
      accounts: number[];
      copy: string;
      at: number;
      scenario: Scenario;
    }
  | { op: "reply"; id: number; copy: string };
function check(
  ok: unknown,
  message = "Check your demo selection.",
): asserts ok {
  if (!ok) throw Error(message);
}
function clean(s: string, max: number) {
  check(
    typeof s === "string" && s.trim() && s.length <= max,
    "Check the text and length.",
  );
  return s.trim();
}
function add(b: Simulation, network: Network, text: string) {
  const name = clean(text, 60);
  check(platforms.includes(network) && b.accounts.length < 40);
  check(
    !b.accounts.some(
      (a) =>
        a.network === network && a.name.toLowerCase() === name.toLowerCase(),
    ),
    "That simulated account already exists.",
  );
  const id = b.accounts.length + 1;
  b.accounts.push({ id, network, name, paused: false, base: 500 + id * 120 });
}
export function initial(): Simulation {
  const b: Simulation = { now: start, accounts: [], posts: [] };
  for (const network of platforms)
    for (const name of ["Terrace", "Orchard"]) {
      add(b, network, name);
      const account = b.accounts.length;
      for (let i = 0; i < 12; i++) {
        const at = start - (i + 8) * day + (i % 4 >= 2 ? 10 : 0) * hour;
        const topic = [
          "mint",
          "basil",
          "thyme",
          "chives",
          "sage",
          "dill",
          "parsley",
          "ginger",
          "oregano",
          "garlic",
          "rosemary",
          "lavender",
        ][i];
        b.posts.push({
          id: b.posts.length + 1,
          account,
          copy:
            i % 2
              ? "How do you grow " + topic + "?"
              : "A quick guide to growing " + topic + ".",
          at,
          scenario: "normal",
          attempts: 1,
          state: "published",
          published: at,
          sample: true,
        });
      }
    }
  return b;
}
function occupied(b: Simulation, account: number, at: number, except?: number) {
  return b.posts.some(
    (p) =>
      p.id !== except &&
      p.account === account &&
      p.at === at &&
      p.state !== "cancelled" &&
      p.state !== "failed",
  );
}
function processDue(b: Simulation) {
  for (const p of b.posts) {
    if (
      !["scheduled", "retrying"].includes(p.state) ||
      p.at > b.now ||
      b.accounts[p.account - 1].paused
    )
      continue;
    p.attempts++;
    if (p.attempts === 1 && p.scenario === "throttle") {
      p.state = "retrying";
      if (occupied(b, p.account, p.at + hour, p.id)) {
        p.state = "failed";
        continue;
      }
      p.at += hour;
      if (p.at > b.now) continue;
      p.attempts++;
    }
    if (p.attempts === 1 && p.scenario === "fail") p.state = "failed";
    else {
      p.state = "published";
      p.published = p.at;
    }
  }
}
export function simulate(prev: Simulation, c: Action): Simulation {
  const b = structuredClone(prev);
  if (c.op === "batch") {
    check(
      Array.isArray(c.rows) && c.rows.length > 0 && c.rows.length <= 31,
      "Choose 1 to 31 captions.",
    );
    const campaign = clean(c.campaign, 80);
    for (const row of c.rows) {
      check(row.at > b.now, "Choose a future start time.");
      apply(b, {
        op: "post",
        accounts: c.accounts,
        campaign,
        copy: row.copy,
        at: row.at,
        scenario: row.scenario,
      });
    }
  } else if (c.op === "retryMany") {
    check(
      Array.isArray(c.ids) &&
        c.ids.length > 0 &&
        c.ids.length <= b.accounts.length &&
        new Set(c.ids).size === c.ids.length,
      "Select one failed delivery per account.",
    );
    for (const id of c.ids) apply(b, { op: "retry", id });
  } else apply(b, c);
  processDue(b);
  return b;
}
function apply(
  b: Simulation,
  c: Exclude<Action, { op: "batch" | "retryMany" }>,
) {
  switch (c.op) {
    case "add":
      add(b, c.network, c.name);
      break;
    case "pause": {
      const a = b.accounts.find((a) => a.id === c.id);
      check(a);
      a.paused = !a.paused;
      if (!a.paused)
        for (const p of b.posts)
          if (
            p.account === a.id &&
            p.at <= b.now &&
            (p.state === "scheduled" || p.state === "retrying")
          )
            p.state = "failed";
      break;
    }
    case "advance":
      check([hour, day, 7 * day].includes(c.ms));
      b.now += c.ms;
      break;
    case "post": {
      check(
        Array.isArray(c.accounts) &&
          c.accounts.length &&
          new Set(c.accounts).size === c.accounts.length &&
          c.accounts.every((id) =>
            b.accounts.some((a) => a.id === id && !a.paused),
          ),
        "Select active demo accounts.",
      );
      const copy = clean(c.copy, 2000);
      check(
        Number.isSafeInteger(c.at) &&
          c.at >= b.now &&
          c.at <= b.now + 365 * day,
        "Choose a demo time within the next year.",
      );
      check(["normal", "throttle", "fail"].includes(c.scenario));
      check(
        b.posts.length + c.accounts.length <= 1000,
        "Demo full. Reset to start over.",
      );
      for (const account of c.accounts) {
        check(
          !occupied(b, account, c.at),
          "A destination already has that time. Advance the clock or choose another slot.",
        );
        b.posts.push({
          id: b.posts.length + 1,
          account,
          copy,
          at: c.at,
          scenario: c.scenario,
          ...(c.campaign === undefined
            ? {}
            : { campaign: clean(c.campaign, 80) }),
          state: "scheduled",
          attempts: 0,
        });
      }
      break;
    }
    case "retry":
    case "cancel":
    case "reply": {
      const p = b.posts.find((p) => p.id === c.id);
      check(p);
      if (c.op === "cancel") {
        check(["failed", "scheduled", "retrying"].includes(p.state));
        p.state = "cancelled";
        break;
      }
      check(!b.accounts[p.account - 1].paused, "Resume the account first.");
      if (c.op === "reply") {
        check(!p.reply && metrics(p, b.now).comments > 0);
        p.reply = clean(c.copy, 500);
        break;
      }
      check(p.state === "failed");
      check(
        !occupied(b, p.account, b.now, p.id),
        "Another post occupies this time. Advance the clock before retrying.",
      );
      p.scenario = "normal";
      p.at = b.now;
      p.state = "scheduled";
      break;
    }
    default:
      throw Error("Unknown demo action.");
  }
}
export function replay(data: unknown) {
  check(Array.isArray(data) && data.length <= 500);
  return data.reduce<Simulation>((b, c) => simulate(b, c), initial());
}
function question(copy: string) {
  return /[?？]/u.test(copy.split(/[.!。\n]/u)[0]);
}
function evening(at: number) {
  return new Date(at + 8 * hour).getUTCHours() >= 15;
}
export function metrics(p: Post, now: number, windowHours = 168) {
  if (p.published === undefined || p.published > now)
    return { views: 0, likes: 0, comments: 0, follows: 0 };
  const age = Math.min(windowHours, 168, (now - p.published) / hour);
  const reach = age < 24 ? (0.6 * age) / 24 : 0.6 + (0.4 * (age - 24)) / 144;
  const variation = (p.id * 31 + p.account * 13) % 101;
  const views = Math.floor((650 + variation * 7 + p.account * 40) * reach);
  const rate =
    2 +
    Number(question(p.copy) === (p.account % 2 === 1)) * 3 +
    Number(evening(p.published) === (p.account % 3 !== 0)) * 2 +
    variation / 120;
  const likes = Math.floor((views * rate) / 100);
  return {
    views,
    likes,
    comments: Math.floor(likes / 6),
    follows: Math.floor(likes / 9),
  };
}
export const comment = (p: Post) =>
  [
    "Can you show the first step?",
    "How long did this take?",
    "What would you recommend for beginners?",
  ][p.id % 3];
export function totals(posts: Post[], now: number, windowHours: number) {
  let views = 0,
    likes = 0,
    comments = 0,
    follows = 0,
    count = 0;
  for (const p of posts) {
    if (p.published === undefined || now - p.published < windowHours * hour)
      continue;
    const m = metrics(p, now, windowHours);
    views += m.views;
    likes += m.likes;
    comments += m.comments;
    follows += m.follows;
    count++;
  }
  return {
    count,
    views,
    likes,
    comments,
    follows,
    rate: views ? (100 * (likes + comments)) / views : undefined,
  };
}

// A small k-nearest-neighbors regressor. Only completed first-day outcomes
// from the selected channel are visible to the learner.
export function recommend(b: Simulation, id: number) {
  const rows = b.posts.flatMap((p) => {
    if (
      p.account !== id ||
      p.published === undefined ||
      p.published + day > b.now
    )
      return [];
    const m = metrics(p, b.now, 24);
    return [
      {
        q: question(p.copy),
        pm: evening(p.published),
        rate: (100 * (m.likes + m.comments)) / m.views,
        at: p.published,
      },
    ];
  });
  const candidates = [false, true].flatMap((q) =>
    [false, true].map((pm) => ({ q, pm })),
  );
  function predict(query: { q: boolean; pm: boolean }, training: typeof rows) {
    const distance = (r: (typeof rows)[number]) =>
      Number(query.q !== r.q) + Number(query.pm !== r.pm);
    const neighbors = training
      .slice()
      .sort((a, b) => distance(a) - distance(b) || b.at - a.at)
      .slice(0, 3);
    return neighbors.reduce((s, r) => s + r.rate, 0) / neighbors.length;
  }
  if (
    candidates.some(
      (c) => rows.filter((r) => r.q === c.q && r.pm === c.pm).length < 3,
    )
  )
    return;
  const ranked = candidates
    .map((c) => ({ ...c, rate: predict(c, rows) }))
    .sort((a, b) => b.rate - a.rate);
  const mean = rows.reduce((s, r) => s + r.rate, 0) / rows.length;
  const error =
    rows.reduce(
      (s, r, i) =>
        s +
        Math.abs(
          r.rate -
            predict(
              r,
              rows.filter((_, j) => j !== i),
            ),
        ),
      0,
    ) / rows.length;
  const baseline =
    rows.reduce(
      (s, r) =>
        s +
        Math.abs(r.rate - (mean * rows.length - r.rate) / (rows.length - 1)),
      0,
    ) / rows.length;
  if (error >= baseline || ranked[0].rate - ranked[1].rate < 0.1) return;
  const best = ranked[0];
  const target = toTime(
    localTime(b.now).slice(0, 10) + (best.pm ? "T19:00" : "T09:00"),
  );
  return {
    ...best,
    at: target > b.now ? target : target + day,
    n: rows.length,
    error,
    baseline,
  };
}
export function rewrite(copy: string, q: boolean) {
  const body = clean(copy, 2000);
  const lead = q
    ? "What would you try first?"
    : "Here’s a practical starting point.";
  return question(body) === q ? body : lead + "\n" + body;
}
