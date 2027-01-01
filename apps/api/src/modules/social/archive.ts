import { description, mediaId } from "./board";
import { validateCut } from "./video";
import { createHash, randomUUID } from "node:crypto";
import { validateExperiments } from "./experiments";
import { validateProposal } from "./ideas";
import type { Account, SocialBoard } from "@veyra/contracts";
export const limit = 16 * 1024 * 1024;
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid social archive");
}
function shape(v: object, keys: string) {
  const allowed = keys.split(" ");
  check(
    v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      Object.keys(v).every((k) => allowed.includes(k)),
  );
}
function str(v: string) {
  check(typeof v === "string" && !v.includes("\0"));
  return v;
}
function id(v: string) {
  check(/^[a-zA-Z0-9_-]{1,256}$/.test(str(v)));
  return v;
}
function date(v: string) {
  check(new Date(str(v)).toISOString() === v);
}
function count(n: number) {
  check(Number.isSafeInteger(n) && n >= 0);
}
function unique(values: string[]) {
  check(Array.isArray(values) && new Set(values).size === values.length);
}
function validate(b: SocialBoard, uncertain: string[]) {
  shape(
    b,
    "version brands accounts groups posts inbox charges ideas experiments",
  );
  count(b.version);
  for (const rows of [
    b.brands,
    b.accounts,
    b.posts,
    b.inbox,
    b.groups ?? [],
    b.ideas ?? [],
    b.charges ?? [],
    uncertain,
  ])
    check(Array.isArray(rows));
  unique(
    b.accounts.map((a) =>
      JSON.stringify([a.network, str(a.name).toLowerCase()]),
    ),
  );
  unique(b.brands);
  b.brands.forEach((n) => check(str(n).trim()));
  const accounts = new Map(b.accounts.map((a) => [id(a.id), a]));
  check(accounts.size === b.accounts.length);
  for (const a of b.accounts) {
    shape(
      a,
      "id brand name network language paused pauseGeneration restoredIdentity",
    );
    check(
      b.brands.includes(a.brand) &&
        str(a.name).trim() &&
        str(a.language).trim() &&
        typeof a.paused === "boolean",
    );
    check(["facebook", "instagram", "tiktok", "x"].includes(a.network));
    if (a.pauseGeneration !== undefined) count(a.pauseGeneration);
    if (a.restoredIdentity !== undefined) id(a.restoredIdentity);
  }
  unique((b.ideas ?? []).map((i) => id(i.id)));
  for (const i of b.ideas ?? []) {
    shape(
      i,
      "id account batch createdAt origin original proposal editedAt status decidedAt topic style",
    );
    check(
      accounts.has(i.account) &&
        ["local", "model"].includes(i.origin) &&
        ["pending", "accepted", "rejected"].includes(i.status),
    );
    id(i.batch);
    date(i.createdAt);
    validateProposal(i.original);
    validateProposal(i.proposal);
    if (i.editedAt !== undefined) date(i.editedAt);
    if (i.status === "pending") check(i.decidedAt === undefined);
    else date(i.decidedAt!);
    if (i.status === "accepted") id(i.topic!);
    else check(i.topic === undefined);
    if (i.status === "accepted" && i.proposal.format === "Video")
      check(["Simple", "Color", "Documentary"].includes(i.style!));
    else check(i.style === undefined);
  }
  for (const g of b.groups ?? []) {
    shape(g, "brand name ids");
    unique(g.ids);
    check(
      str(g.name).trim() &&
        g.ids.length &&
        g.ids.every(
          (i) => accounts.has(i) && accounts.get(i)?.brand === g.brand,
        ),
    );
  }
  for (const c of b.charges ?? []) {
    shape(c, "month amount");
    str(c.month);
    count(c.amount);
  }
  const posts = new Map(b.posts.map((p) => [id(p.id), p]));
  check(posts.size === b.posts.length);
  unique(uncertain);
  for (const key of uncertain)
    check(
      posts.has(key) && ["scheduled", "paused"].includes(posts.get(key)!.state),
    );
  for (const p of b.posts) {
    shape(
      p,
      "id account title plan at state text source remoteId latest url imported metrics history campaign attachment retryable production label alt auto",
    );
    const a = accounts.get(p.account);
    check(
      a &&
        ["scheduled", "draft", "paused", "recorded", "cancelled"].includes(
          p.state,
        ),
    );
    id(p.plan);
    if (p.production !== undefined) {
      shape(p.production, "topic cut");
      id(p.production.topic);
      check(!p.attachment);
      if (p.production.cut !== undefined) {
        shape(
          p.production.cut,
          "revision job digest ratio fit start end cover placement costSen",
        );
        validateCut(p.production.cut);
        check(
          p.source?.kind === "Video" &&
            p.source.topic === p.production.topic &&
            p.source.revision === p.production.cut.revision,
        );
      } else check(!p.source && !["scheduled", "recorded"].includes(p.state));
    }
    if (p.retryable !== undefined)
      check(p.retryable === true && p.state === "paused");
    if (p.campaign !== undefined)
      check(
        str(p.campaign).trim() === p.campaign &&
          p.campaign.length > 0 &&
          p.campaign.length <= 80,
      );
    if (p.attachment !== undefined) {
      shape(p.attachment, "topic asset");
      id(p.attachment.topic);
      id(p.attachment.asset);
    }
    if (p.label !== undefined) {
      shape(p.label, "of on reason");
      mediaId(p.label.of);
      check(typeof p.label.on === "boolean");
      if (p.label.reason !== undefined)
        check(!p.label.on && str(p.label.reason).trim() && p.label.reason.length <= 200);
    }
    if (p.auto !== undefined) {
      shape(p.auto, "at read");
      date(p.auto.at);
      if (p.auto.read !== undefined) date(p.auto.read);
    }
    if (p.alt !== undefined) {
      shape(p.alt, "of text");
      mediaId(p.alt.of);
      if (p.alt.text !== null) description(p.alt.text);
    }
    str(p.title);
    str(p.text);
    date(p.at);
    if (p.imported !== undefined) check(typeof p.imported === "boolean");
    if (p.remoteId !== undefined) id(p.remoteId);
    if (p.url !== undefined) {
      const u = new URL(str(p.url));
      check(
        u.protocol === "https:" &&
          !u.username &&
          !u.password &&
          !u.port &&
          u.hostname.replace(/^www\./, "") === a.network + ".com" &&
          u.pathname.length > 1,
      );
    }
    if (p.source !== undefined) {
      const s = p.source;
      shape(s, "topic kind revision captionRevision");
      check(["Post", "Video"].includes(s.kind));
      str(s.topic);
      str(s.revision);
      if (s.captionRevision !== undefined) str(s.captionRevision);
    }
    if (p.latest !== undefined) {
      shape(p.latest, "at likes comments");
      date(p.latest.at);
      if (p.latest.likes !== undefined) count(p.latest.likes);
      if (p.latest.comments !== undefined) count(p.latest.comments);
    }
    check(Array.isArray(p.metrics) && Array.isArray(p.history));
    unique(p.metrics.map((m) => String(m.hours)));
    for (const m of p.metrics) {
      shape(m, "hours views interactions capturedAt details");
      if (m.capturedAt !== undefined) date(m.capturedAt);
      if (m.details !== undefined) {
        const d = m.details;
        shape(d, "format hook promotion definition costSen completionPercent");
        check(
          m.capturedAt &&
            ["Unknown", "Post", "Video"].includes(d.format) &&
            ["Question", "Statement", "Other", "Unknown"].includes(d.hook) &&
            ["Organic", "Paid", "Unknown"].includes(d.promotion) &&
            ["Likes and comments", "All interactions", "Unknown"].includes(
              d.definition,
            ),
        );
        if (d.completionPercent !== undefined)
          check(
            d.format === "Video" &&
              m.views > 0 &&
              Number.isFinite(d.completionPercent) &&
              d.completionPercent >= 0 &&
              d.completionPercent <= 100,
          );
        if (d.costSen !== undefined) count(d.costSen);
      }
      check([24, 168].includes(m.hours));
      count(m.views);
      count(m.interactions);
    }
    for (const e of p.history) {
      shape(e, "at action");
      date(e.at);
      str(e.action);
    }
  }
  validateExperiments(b);
  unique(b.inbox.map((t) => id(t.id)));
  for (const t of b.inbox) {
    shape(t, "id remoteId postId account kind text reply closed delivery");
    check(
      accounts.has(t.account) &&
        ["message", "comment"].includes(t.kind) &&
        typeof t.closed === "boolean",
    );
    str(t.text);
    str(t.reply);
    if (t.postId !== undefined)
      check(posts.get(t.postId)?.account === t.account);
    if (t.remoteId !== undefined) {
      id(t.remoteId);
      check(accounts.get(t.account)?.restoredIdentity);
    }
    if (t.delivery !== undefined) {
      const d = t.delivery;
      shape(d, "state text at receipt");
      check(["confirmed", "unknown"].includes(d.state));
      str(d.text);
      date(d.at);
      if (d.receipt !== undefined) id(d.receipt);
    }
  }
}
function digest(payload: unknown) {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}
export function archive(
  board: SocialBoard,
  identity: (a: Account) => string | undefined,
) {
  const b = structuredClone(board),
    uncertain: string[] = [];
  for (const a of b.accounts)
    a.restoredIdentity = identity(a) ?? a.restoredIdentity;
  const accounts = new Map(b.accounts.map((a) => [a.id, a]));
  for (const p of b.posts) {
    if (p.dispatch?.state === "sending" || p.dispatch?.state === "uncertain")
      uncertain.push(p.id);
    if (p.dispatch?.identity) {
      const account = accounts.get(p.account);
      check(
        account &&
          (!account.restoredIdentity ||
            account.restoredIdentity === p.dispatch.identity),
      );
      account.restoredIdentity = p.dispatch.identity;
    }
    delete p.dispatch;
  }
  for (const t of b.inbox) if (t.delivery) delete t.delivery.attempt;
  validate(b, uncertain);
  const payload = {
    format: "veyra-social-1",
    createdAt: new Date().toISOString(),
    board: b,
    uncertain,
  };
  const result = { payload, checksum: digest(payload) };
  check(Buffer.byteLength(JSON.stringify(result)) <= limit);
  return result;
}
export function recover(input: unknown): SocialBoard {
  const data = input as ReturnType<typeof archive>;
  shape(data, "payload checksum");
  shape(data.payload, "format createdAt board uncertain");
  check(
    data.payload.format === "veyra-social-1" &&
      data.checksum === digest(data.payload),
  );
  date(data.payload.createdAt);
  const { board: b, uncertain } = structuredClone(data.payload);
  validate(b, uncertain);
  const pending = new Set(uncertain);
  const ids = new Map(b.accounts.map((a) => [a.id, randomUUID()]));
  const remap = (key: string) => ids.get(key)!;
  for (const a of b.accounts) {
    a.id = remap(a.id);
    a.paused = true;
    a.pauseGeneration = 0;
  }
  for (const g of b.groups ?? []) g.ids = g.ids.map(remap);
  for (const e of b.experiments ?? []) e.plan.account = remap(e.plan.account);
  for (const i of b.ideas ?? []) i.account = remap(i.account);
  for (const t of b.inbox) t.account = remap(t.account);
  for (const p of b.posts) {
    p.account = remap(p.account);
    if (p.state === "scheduled") p.state = "paused";
    if (pending.has(p.id))
      p.dispatch = {
        state: "uncertain",
        approval: "",
        generation: "",
        identity: "",
        attempt: "",
        next: p.at,
        tries: 0,
      };
  }
  b.version = 1;
  return b;
}
