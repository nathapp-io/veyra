import { validateCut } from "./video";
import { randomUUID } from "node:crypto";
import type {
  Account,
  Delivery,
  Network,
  SocialAsset,
  SocialBoard,
  SocialChange,
  Source,
} from "@veyra/contracts";
import { xConflict } from "./providers";

import { updateExperiment } from "./experiments";
import { InvalidPlan, updateIdeas } from "./ideas";
export { InvalidPlan };
function check(
  value: unknown,
  message = "Check the required fields.",
): asserts value {
  if (!value) throw new InvalidPlan(message);
}
function field(s: unknown, max = 120) {
  check(
    typeof s === "string" && s.trim() && s.length <= max && !s.includes("\0"),
  );
  return s.trim();
}
function date(s: string) {
  check(
    typeof s === "string" &&
      Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString() === s,
    "Choose a valid time.",
  );
  return s;
}
export const fileKey = (file: SocialAsset) =>
  "file:" + file.topic + ":" + file.asset;
export function mediaId(value: unknown): string {
  check(typeof value === "string" && /^[\w:-]{1,600}$/.test(value));
  return value;
}
/** Instagram documents 1,000 characters for an image. */
export function description(value: unknown): string {
  const text = field(value, 4000);
  check(
    [...text].length <= 1000 && text.isWellFormed(),
    "Use at most 1,000 characters for the description.",
  );
  return text;
}
const hosts: Record<Network, string> = {
  facebook: "facebook.com",
  instagram: "instagram.com",
  x: "x.com",
  tiktok: "tiktok.com",
};
function receipt(url: string, account: Account, board: SocialBoard) {
  const root = hosts[account.network];
  const link = URL.parse(field(url, 2048));
  check(
    link &&
      link.protocol === "https:" &&
      !link.username &&
      !link.password &&
      !link.port &&
      (link.hostname === root || link.hostname === "www." + root) &&
      link.pathname.length > 1,
    "Use a post link from the selected network.",
  );
  link.hostname = root;
  link.hash = "";
  const keys = [...link.searchParams.keys()];
  for (const k of keys)
    if (!["story_fbid", "id", "v"].includes(k)) link.searchParams.delete(k);
  link.searchParams.sort();
  link.pathname = link.pathname.replace(/\/+$/, "");
  check(
    !board.posts.some(
      (p) =>
        p.account === account.id &&
        p.url?.replace(/^https:\/\/www\./, "https://").replace(/\/$/, "") ===
          link.href,
    ),
    "This link is already in the account history.",
  );
  return link.href;
}
export function emptyBoard(): SocialBoard {
  return { version: 0, brands: [], accounts: [], posts: [], inbox: [] };
}
export function changeBoard(
  previous: SocialBoard,
  c: SocialChange,
  stale: string[] = [],
  now = new Date(),
): SocialBoard {
  const b = structuredClone(previous);
  check(c && typeof c === "object");
  const account = (id: string) => {
    const a = b.accounts.find((a) => a.id === id);
    check(a, "Choose an account.");
    return a;
  };
  const post = (id: string) => {
    const p = b.posts.find((p) => p.id === id);
    check(p);
    return p;
  };
  const event = (p: Delivery, action: string) =>
    p.history.push({ at: now.toISOString(), action });
  /** The creator has dealt with a post that Veyra wrote. */
  const read = (p: Delivery) => {
    if (p.auto && !p.auto.read) p.auto.read = now.toISOString();
  };
  const editable = (p: Delivery) => {
    check(
      !p.dispatch || p.dispatch.state === "queued",
      "Delivery is already in progress or requires reconciliation.",
    );
    delete p.dispatch;
    delete p.retryable;
    check(
      p.state !== "recorded" && p.state !== "cancelled",
      "That post is already closed.",
    );
  };
  function schedule(p: Delivery) {
    const a = account(p.account);
    check(
      !p.production || p.production.cut,
      "Approve the final video for this account first.",
    );
    check(
      !a.paused && !stale.includes(p.id),
      "Account paused or source needs review.",
    );
    check(Date.parse(p.at) > now.getTime(), "Choose a future time.");
    const others = b.posts.filter(
      (q) =>
        q.id !== p.id && (q.state === "scheduled" || q.state === "recorded"),
    );
    check(
      !others.some((q) => q.account === a.id && q.at === p.at),
      "That account already has a post in this slot.",
    );
    if (a.network === "x")
      check(
        !xConflict(
          p.text,
          others
            .filter((q) => account(q.account).network === "x")
            .map((q) => q.text),
        ),
        "Review similar X posts before scheduling.",
      );
    p.state = "scheduled";
    event(p, "Reminder scheduled");
  }
  function createPlan(c: Extract<SocialChange, { op: "plan" }>) {
    check(
      Array.isArray(c.variants) &&
        c.variants.length > 0 &&
        c.variants.length <= 50 &&
        typeof c.schedule === "boolean",
    );
    let topic: string | undefined;
    if (c.video !== undefined) {
      check(
        c.video &&
          typeof c.video === "object" &&
          !c.schedule &&
          !c.source &&
          !c.attachment,
        "Start a video as a standalone draft.",
      );
      if ("topic" in c.video) topic = field(c.video.topic);
      else {
        check(["Color", "Simple", "Documentary"].includes(c.video.style));
        field(c.title, 160);
        topic = randomUUID();
      }
    }
    const plan = randomUUID(),
      seen = new Set<string>();
    let source: Source | undefined;
    if (c.source !== undefined) {
      check(c.source && ["Post", "Video"].includes(c.source.kind));
      source = {
        topic: field(c.source.topic),
        kind: c.source.kind,
        revision: field(c.source.revision),
      };
      if (c.source.captionRevision !== undefined) {
        check(source.kind === "Video");
        source.captionRevision = field(c.source.captionRevision);
      }
    }
    let brand: string | undefined;
    for (const v of c.variants) {
      check(v);
      const a = account(v.account);
      brand ??= a.brand;
      check(
        a.brand === brand && !seen.has(a.id),
        "Choose distinct destinations within one brand.",
      );
      seen.add(a.id);
      const p: Delivery = {
        plan,
        id: randomUUID(),
        title: field(c.title, 250),
        account: a.id,
        text: field(v.text, 10000),
        at: date(v.at),
        state: "draft",
        metrics: [],
        history: [],
        ...(source ? { source } : {}),
        ...(topic ? { production: { topic } } : {}),
        ...(c.campaign !== undefined
          ? { campaign: field(c.campaign, 80) }
          : {}),
        ...(c.attachment !== undefined
          ? {
              attachment: {
                topic: field(c.attachment?.topic),
                asset: field(c.attachment?.asset),
              },
              // A description is written for the file it came with.
              ...(c.alt !== undefined
                ? {
                    alt: {
                      of: fileKey(c.attachment),
                      text: c.alt === null ? null : description(c.alt),
                    },
                  }
                : {}),
            }
          : {}),
      };
      event(p, "Created");
      b.posts.unshift(p);
      if (c.schedule) schedule(p);
    }
  }
  function assigned(p: Delivery) {
    return b.experiments?.some((e) =>
      e.cycles.some(
        (pair) => pair.baseline.post === p.id || pair.test.post === p.id,
      ),
    );
  }
  switch (c.op) {
    case "startExperiment":
    case "addCycle":
    case "noteCycle":
    case "stopExperiment":
      updateExperiment(b, c, now.toISOString(), stale);
      break;
    case "propose":
    case "acceptIdea":
    case "editIdea":
    case "rejectIdea":
      updateIdeas(b, c, now.toISOString());
      break;
    case "brand": {
      const name = field(c.name);
      check(
        !b.brands.some((n) => n.toLowerCase() === name.toLowerCase()),
        "Brand already exists.",
      );
      b.brands.push(name);
      break;
    }
    case "account": {
      const name = field(field(c.name).replace(/^@+/, ""));
      check(
        b.brands.includes(c.brand) &&
          typeof c.network === "string" &&
          Object.hasOwn(hosts, c.network),
      );
      check(
        !b.accounts.some(
          (a) =>
            a.network === c.network &&
            a.name.toLowerCase() === name.toLowerCase(),
        ),
        "Account already exists.",
      );
      b.accounts.push({
        brand: c.brand,
        network: c.network,
        name,
        language: field(c.language, 50),
        paused: false,
        id: randomUUID(),
      });
      break;
    }
    case "group": {
      const name = field(c.name);
      check(
        Array.isArray(c.ids) &&
          c.ids.length &&
          c.ids.length <= 50 &&
          c.ids.every((id) => account(id).brand === c.brand) &&
          new Set(c.ids).size === c.ids.length,
      );
      const groups = (b.groups ??= []);
      check(
        !groups.some((g) => g.brand === c.brand && g.name === name),
        "Group name already exists.",
      );
      groups.push({ brand: c.brand, name, ids: [...c.ids] });
      break;
    }
    case "language": {
      // Saved captions, schedules and connections keep their own state.
      account(c.id).language = field(c.language, 50);
      break;
    }
    case "toggle": {
      const a = account(c.id);
      a.paused = !a.paused;
      if (a.paused) a.pauseGeneration = (a.pauseGeneration ?? 0) + 1;
      if (a.paused)
        for (const p of b.posts)
          if (
            p.account === a.id &&
            p.state === "scheduled" &&
            p.dispatch?.state !== "sending" &&
            p.dispatch?.state !== "uncertain"
          ) {
            delete p.dispatch;
            p.state = "paused";
            event(p, "Account paused");
          }
      break;
    }
    case "plan":
      createPlan(c);
      break;
    case "approveVideo": {
      const p = post(c.id);
      check(
        p.production &&
          p.state === "draft" &&
          !p.dispatch &&
          !assigned(p) &&
          c.confirmed === true,
        "Only an unassigned video draft can accept a cut.",
      );
      const cut = validateCut(c.cut);
      p.production.cut = cut;
      delete p.label;
      delete p.alt;
      p.source = {
        topic: p.production.topic,
        kind: "Video",
        revision: cut.revision,
      };
      event(p, "Reviewed video " + cut.job + " · " + cut.ratio);
      break;
    }
    case "batch": {
      check(
        Array.isArray(c.rows) && c.rows.length > 0 && c.rows.length <= 31,
        "Choose 1–31 captions.",
      );
      const campaign = field(c.campaign, 80);
      const first = c.rows[0]?.variants;
      check(
        Array.isArray(first) && first.length * c.rows.length <= 500,
        "Select up to 500 deliveries.",
      );
      const destinations = new Set(first.map((v) => v?.account));
      for (const row of c.rows) {
        check(
          Array.isArray(row?.variants) &&
            row.variants.length === first.length &&
            row.variants.every(
              (v) =>
                v && destinations.has(v.account) && !account(v.account).paused,
            ),
          "Use the same active accounts for every caption.",
        );
        createPlan({
          op: "plan",
          campaign,
          title: row.title,
          variants: row.variants,
          schedule: c.schedule,
        });
      }
      break;
    }
    case "retryFailed": {
      check(
        c.confirmed === true &&
          Array.isArray(c.ids) &&
          c.ids.length > 0 &&
          c.ids.length <= 50 &&
          new Set(c.ids).size === c.ids.length,
      );
      const brand = account(post(c.ids[0]).account).brand;
      for (const id of c.ids) {
        const p = post(id);
        check(
          p.retryable === true &&
            p.state === "paused" &&
            !p.dispatch &&
            !p.remoteId &&
            !p.url &&
            account(p.account).brand === brand &&
            !assigned(p),
          "Choose confirmed failures within one brand. Review experimental posts separately.",
        );
        p.at = date(c.at);
        delete p.retryable;
        schedule(p);
        read(p);
        event(
          p,
          "Retry scheduled as a manual reminder. Live delivery requires fresh approval.",
        );
      }
      break;
    }
    case "campaign": {
      check(
        Array.isArray(c.ids) &&
          c.ids.length > 0 &&
          c.ids.length <= 500 &&
          new Set(c.ids).size === c.ids.length,
      );
      const brand = account(post(c.ids[0]).account).brand;
      for (const id of c.ids) {
        const p = post(id);
        check(
          account(p.account).brand === brand,
          "Select posts within one brand.",
        );
        if (c.name === null) delete p.campaign;
        else p.campaign = field(c.name, 80);
      }
      break;
    }
    case "move": {
      const p = post(c.id);
      check(
        !p.dispatch &&
          (p.state === "draft" || p.state === "scheduled") &&
          !stale.includes(p.id) &&
          !account(p.account).paused,
        "Only active drafts and manual reminders can move.",
      );
      check(!assigned(p), "Experiment assignments cannot move.");
      p.at = date(c.at);
      check(Date.parse(p.at) > now.getTime(), "Choose a future time.");
      if (p.state === "scheduled") schedule(p);
      else event(p, "Draft time changed");
      break;
    }
    case "edit": {
      const p = post(c.id);
      editable(p);
      const text = field(c.text, 10000);
      if (text !== p.text) read(p);
      p.text = text;
      p.at = date(c.at);
      p.state = "draft";
      event(p, "Edited • schedule cleared");
      break;
    }
    // The controller compares `of` with the media the post has now.
    case "label": {
      const p = post(c.id);
      editable(p);
      check(typeof c.on === "boolean" && !(c.on && c.reason !== undefined));
      const reason = c.reason === undefined ? undefined : field(c.reason, 200);
      p.label = {
        of: mediaId(c.of),
        on: c.on,
        ...(reason === undefined ? {} : { reason }),
      };
      event(
        p,
        c.on ? "AI label on" : "AI label off" + (reason ? " · " + reason : ""),
      );
      break;
    }
    case "describe": {
      const p = post(c.id);
      editable(p);
      if (c.text === "") delete p.alt;
      else
        p.alt = {
          of: mediaId(c.of),
          text: c.text === null ? null : description(c.text),
        };
      event(p, "Image description changed");
      break;
    }
    case "schedule":
    case "pause":
    case "cancel": {
      check(
        Array.isArray(c.ids) &&
          c.ids.length > 0 &&
          new Set(c.ids).size === c.ids.length,
      );
      for (const id of c.ids) {
        const p = post(id);
        check(
          c.op !== "schedule" || !p.retryable,
          "Review the failed delivery and confirm a new retry time.",
        );
        editable(p);
        if (c.op === "schedule") {
          schedule(p);
          read(p);
        }
        else {
          p.state = c.op === "pause" ? "paused" : "cancelled";
          event(p, p.state);
        }
      }
      break;
    }
    case "read": {
      const p = post(c.id);
      check(p.auto, "Only posts prepared by Veyra are marked as read.");
      read(p);
      break;
    }
    case "reconcile": {
      const original = post(c.id),
        imported = post(c.receiptId);
      check(
        original.dispatch?.state === "uncertain" &&
          original.account === imported.account &&
          imported.imported &&
          imported.state === "recorded" &&
          imported.url,
        "Select an imported post from this account.",
      );
      original.state = "recorded";
      original.url = imported.url;
      original.at = imported.at;
      original.remoteId = imported.remoteId;
      original.latest = imported.latest;
      original.metrics = imported.metrics;
      original.history.push(...imported.history);
      delete original.dispatch;
      for (const t of b.inbox)
        if (t.postId === imported.id && t.account === original.account)
          t.postId = original.id;
      b.posts = b.posts.filter((p) => p.id !== imported.id);
      event(original, "Operator matched imported receipt " + imported.id);
      break;
    }
    case "resolveReply": {
      const thread = b.inbox.find((t) => t.id === c.id);
      check(
        thread?.delivery?.state === "unknown" && !thread.closed,
        "Only unresolved replies can be closed.",
      );
      thread.closed = true;
      break;
    }
    case "record": {
      const p = post(c.id);
      check(!p.production || p.production.cut, "Review the video first.");
      if (p.dispatch?.state === "uncertain") delete p.dispatch;
      editable(p);
      p.url = receipt(c.url, account(p.account), b);
      p.state = "recorded";
      p.at = now.toISOString();
      read(p);
      event(p, "Manually reported");
      break;
    }
    case "import": {
      const a = account(c.account);
      const at = date(c.at);
      check(at <= now.toISOString(), "Choose a past time.");
      b.posts.unshift({
        id: randomUUID(),
        plan: randomUUID(),
        account: a.id,
        title: field(c.title, 250),
        text: field(c.text, 10000),
        url: receipt(c.url, a, b),
        state: "recorded",
        imported: true,
        at,
        history: [{ at: now.toISOString(), action: "Manual import" }],
        metrics: [],
      });
      break;
    }
    case "measure": {
      const p = post(c.id),
        m = c.measurement;
      check(
        p.state === "recorded" &&
          m &&
          [24, 168].includes(m.hours) &&
          [m.views, m.interactions].every(
            (v) => Number.isSafeInteger(v) && v >= 0,
          ),
      );
      check(
        now.getTime() >= Date.parse(p.at) + m.hours * 3600000,
        "Wait for the measurement window to finish.",
      );
      check(
        !p.metrics.some((x) => x.hours === m.hours),
        "This measurement is already saved.",
      );
      const d = m.details;
      if (d !== undefined) {
        check(
          d &&
            ["Unknown", "Post", "Video"].includes(d.format) &&
            (!p.source || d.format === p.source.kind) &&
            ["Question", "Statement", "Other", "Unknown"].includes(d.hook) &&
            ["Organic", "Paid", "Unknown"].includes(d.promotion) &&
            ["Likes and comments", "All interactions", "Unknown"].includes(
              d.definition,
            ) &&
            (d.completionPercent === undefined ||
              (d.format === "Video" &&
                m.views > 0 &&
                Number.isFinite(d.completionPercent) &&
                d.completionPercent >= 0 &&
                d.completionPercent <= 100)) &&
            (d.costSen === undefined ||
              (Number.isSafeInteger(d.costSen) && d.costSen >= 0)),
          "Check the measurement details.",
        );
      }
      p.metrics.push({
        hours: m.hours,
        views: m.views,
        interactions: m.interactions,
        capturedAt: now.toISOString(),
        ...(d
          ? {
              details: {
                format: d.format,
                hook: d.hook,
                promotion: d.promotion,
                definition: d.definition,
                ...(d.completionPercent !== undefined
                  ? { completionPercent: d.completionPercent }
                  : {}),
                ...(d.costSen !== undefined ? { costSen: d.costSen } : {}),
              },
            }
          : {}),
      });
      event(p, "Recorded " + m.hours + "h metrics");
      break;
    }
    case "receive": {
      check(c.kind === "comment" || c.kind === "message");
      b.inbox.unshift({
        account: account(c.account).id,
        id: randomUUID(),
        kind: c.kind,
        text: field(c.text, 4000),
        reply: "",
        closed: false,
      });
      break;
    }
    case "reply": {
      const t = b.inbox.find((t) => t.id === c.id);
      check(
        t &&
          !t.delivery &&
          typeof c.closed === "boolean" &&
          typeof c.reply === "string" &&
          c.reply.length <= 4000 &&
          !c.reply.includes("\0"),
      );
      t.reply = c.reply;
      t.closed = c.closed;
      break;
    }
    default:
      throw new InvalidPlan("Unknown operation.");
  }
  b.version++;
  return b;
}
