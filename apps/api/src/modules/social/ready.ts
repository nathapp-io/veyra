import { createHash } from "node:crypto";
import { setImmediate as breathe } from "node:timers/promises";
import { Logger } from "@nestjs/common";
import type { Delivery, Network, ReadyCheck, ReadyMedia, ReadyPost, RevisionView, SocialBoard } from "@veyra/contracts";
import { usedWords } from "../brands/avoided-words";
import { brandNameKey } from "../brands/brand-profile";
import { narrationLinesFrom } from "../topics/narration-view";
import type { TopicStore } from "../topics/topic-store";
import { fileKey } from "./board";
import { alike, avoidedCheck, captionCheck, descriptionCheck, factCheck, labelCheck, leftoverCheck, limitChecks, prepare, readyCheck, repeatCheck, type Comparable } from "./ready-rules";
import { approved } from "./video";

const NEAR = 90 * 86_400_000;
type Topics = Pick<TopicStore, "readRevisions" | "readPreview" | "readCutReview" | "listMedia" | "exportCut" | "list" | "listBrands">;
type Made = Pick<ReadyMedia, "of" | "kind" | "origin"> & { cut?: { topic: string; revision: string; job: string } };

/** Reads each thing once while one list is made. */
function once<T>() {
  const known = new Map<string, Promise<T>>();
  return (key: string, read: () => Promise<T>) => {
    if (!known.has(key)) known.set(key, read());
    return known.get(key)!;
  };
}
/** A finished render never changes, so its digest is worked out once. */
const digests = new Map<string, string>();
async function digestOf(topics: Topics, topic: string, revision: string, job: string): Promise<string> {
  const known = digests.get(job);
  if (known) return known;
  const bytes = await topics.exportCut(topic, revision, job, "video");
  if (!Buffer.isBuffer(bytes)) throw new Error("The cut cannot be read");
  if (digests.size >= 500) digests.delete(digests.keys().next().value!);
  const digest = createHash("sha256").update(bytes).digest("hex");
  digests.set(job, digest);
  return digest;
}
function reader(topics: Topics) {
  const media = once<Made | null>(), texts = once<string | null>(), captions = once<string | null>(), cuts = once<Awaited<ReturnType<typeof approved>>>();
  const files = once<Awaited<ReturnType<TopicStore["listMedia"]>>>();
  const listed = (topic: string) => files(topic, () => topics.listMedia(topic));
  async function cutOrigin(topic: string, revision: string, job: string): Promise<Made["origin"]> {
    const ready = (await topics.readPreview(topic, revision))?.lastReady;
    if (ready?.id !== job) throw new Error("The cut is not the current one");
    if (ready.soundtrack.kind === "narration") return "made";
    const assets = await listed(topic) ?? [];
    return ready.visuals.some(id => assets.find(asset => asset.id === id)?.generated) ? "made" : "unknown";
  }
  return {
    /** The media of a post as it is now. Null for text only, or for a video nobody approved yet. */
    media(p: Delivery): Promise<Made | null> {
      const { attachment, production, source } = p;
      if (attachment) return media(fileKey(attachment), async () => {
        const asset = (await listed(attachment.topic))?.find(({ id }) => id === attachment.asset);
        if (!asset) throw new Error("The attached file is gone");
        return { of: fileKey(attachment), kind: asset.mime.startsWith("image/") ? "image" : "video", origin: asset.generated ? "made" : "unknown" };
      });
      const cut = production?.cut;
      if (cut) return media("cut:" + cut.digest + cut.job, async () => ({ of: "cut:" + cut.digest, kind: "video", origin: await cutOrigin(production.topic, cut.revision, cut.job),
        cut: { topic: production.topic, revision: cut.revision, job: cut.job } }));
      if (production || source?.kind !== "Video") return Promise.resolve(null);
      return media("video:" + source.topic + source.revision, async () => {
        const current = await cuts(source.topic, () => approved(topics as TopicStore, source.topic));
        if (current?.revision !== source.revision) throw new Error("The video is not approved");
        // Named by its content, as a cut made in Social is, so the same video rendered again keeps its choice.
        return { of: "cut:" + await digestOf(topics, source.topic, current.revision, current.job), kind: "video", origin: await cutOrigin(source.topic, current.revision, current.job), cut: { topic: source.topic, ...current } };
      });
    },
    /** The exact approved text, whichever revision is current now. */
    text: (topic: string, kind: "Post" | "Video", revision: string) => texts([topic, kind, revision].join(), async () => {
      const view = await topics.readRevisions(topic, kind) as RevisionView | null;
      return view?.history?.find(({ revision: { id } }) => id === revision)?.revision.text ?? null;
    }),
    captions: ({ topic, revision, job }: NonNullable<Made["cut"]>) => captions(job, async () => {
      const bytes = await topics.exportCut(topic, revision, job, "captions");
      if (!Buffer.isBuffer(bytes)) throw new Error("The cut cannot be read");
      return bytes.length ? bytes.toString() : null;
    }),
  };
}
type Reader = ReturnType<typeof reader>;

/** The label the creator chose for exactly this media, or Veyra's default. */
function withChoice(p: Delivery, { of, kind, origin }: Made): ReadyMedia {
  const own = p.label?.of === of ? p.label : undefined;
  return { of, kind, origin, label: own ? (own.on ? "on" : "off") : origin === "made" ? "on" : "undecided",
    ...(own?.reason !== undefined ? { reason: own.reason } : {}), ...(p.alt?.of === of ? { alt: p.alt.text } : {}) };
}
export async function mediaOf(topics: Topics, p: Delivery): Promise<ReadyMedia | null> {
  const made = await reader(topics).media(p).catch(() => null);
  return made && withChoice(p, made);
}

const spoken = (script: string) => { const lines = narrationLinesFrom(script); return lines && Object.values(lines); };

async function readyPost(read: Reader, p: Delivery, network: Network, stale: "stale" | "unread" | undefined, avoid: readonly string[] | null, repeats: number): Promise<ReadyPost> {
  const checks: ReadyCheck[] = [...limitChecks(network, p.text), leftoverCheck(p.text)];
  /** A check that cannot run says so. It never hides the others. */
  const attempt = async <T>(name: ReadyCheck["check"], text: string, work: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await work();
    } catch {
      checks.push(readyCheck(name, "unknown", text));
      return undefined;
    }
  };
  const { source } = p;
  if (p.production && !p.production.cut) checks.push(readyCheck("source", "fix", "No video is approved for this post yet."));
  else if (!source) checks.push(readyCheck("source", "look", "No source is linked, so numbers and links were not compared."));
  else {
    checks.push(stale === "unread" ? readyCheck("source", "unknown", "Whether the source is still approved could not be checked.") : stale ? readyCheck("source", "fix", "The source changed or is no longer approved.") : readyCheck("source", "fine", "The source is approved."));
    await attempt("facts", "The approved source could not be read.", async () => {
      const own = await read.text(source.topic, source.kind, source.revision);
      const caption = source.captionRevision ? await read.text(source.topic, "Post", source.captionRevision) : "";
      if (own === null || caption === null) throw new Error("A revision is gone");
      checks.push(factCheck([source.kind === "Video" ? spoken(own)?.join("\n") ?? own : own, caption].join("\n"), p.text));
    });
  }
  if (avoid) checks.push(avoidedCheck(usedWords(avoid, [p.text])));
  checks.push(repeatCheck(repeats));

  const made = await attempt("label", "The media could not be read, so its AI label is not known.", () => read.media(p));
  if (!made) return { id: p.id, checks, media: null };
  const media = withChoice(p, made);
  checks.push(labelCheck(media));
  if (media.kind === "image") checks.push(descriptionCheck(media.alt));
  else if (!made.cut) checks.push(readyCheck("captions", "unknown", "Veyra cannot see whether an imported video has captions."));
  else await attempt("captions", "The captions could not be read.", async () => {
    const script = await read.text(made.cut!.topic, "Video", made.cut!.revision), cut = p.production?.cut;
    checks.push(captionCheck(script === null ? null : spoken(script), await read.captions(made.cut!), !!(cut?.start || cut?.end)));
  });
  return { id: p.id, checks, media };
}

/** Counts, for each open post, the others within 90 days that say nearly the same. */
async function repeats(posts: readonly Delivery[], group: (p: Delivery) => string): Promise<Map<string, number>> {
  const found = new Map<string, number>(), groups = new Map<string, Delivery[]>();
  for (const p of posts) {
    const key = group(p), others = groups.get(key);
    if (others) others.push(p); else groups.set(key, [p]);
  }
  let rested = Date.now();
  // Long lists must not hold up deliveries or other requests.
  const rest = async () => { if (Date.now() - rested > 15) { await breathe(); rested = Date.now(); } };
  for (const others of groups.values()) {
    const rows: { id: string; at: number; open: boolean; text: Comparable }[] = [];
    for (const p of others) { rows.push({ id: p.id, at: Date.parse(p.at), open: isOpen(p), text: prepare(p.text) }); await rest(); }
    rows.sort((a, b) => a.at - b.at);
    for (const [i, a] of rows.entries()) {
      for (let j = i + 1; j < rows.length && rows[j]!.at - a.at <= NEAR; j++) {
        const b = rows[j]!;
        if (!(a.open || b.open) || !alike(a.text, b.text)) continue;
        for (const { id } of [a, b]) found.set(id, (found.get(id) ?? 0) + 1);
      }
      await rest();
    }
  }
  return found;
}
const isOpen = (p: Delivery) => p.state === "draft" || p.state === "scheduled" || p.state === "paused";

/** Every open post as it is saved. Reads only. `unread` names the posts whose source could not be read. */
export async function readyPosts(topics: Topics, board: SocialBoard, { stale, unread }: { stale: readonly string[]; unread: readonly string[] }): Promise<ReadyPost[]> {
  const read = reader(topics), sources = new Map<string, "stale" | "unread">([...stale.map(id => [id, "stale"] as const), ...unread.map(id => [id, "unread"] as const)]);
  const accounts = new Map(board.accounts.map(account => [account.id, account]));
  const profiles = await topics.listBrands().catch(() => null);
  const avoid = (name: string) => profiles?.find(brand => brandNameKey(brand.name) === brandNameKey(name))?.avoidWords ?? null;
  const open = board.posts.filter(p => accounts.has(p.account) && isOpen(p));
  // X compares all of its accounts, as its own rule about similar posts does.
  const similar = await repeats(board.posts.filter(p => p.state !== "cancelled"), p => accounts.get(p.account)?.network === "x" ? "x" : p.account);
  const result = new Map<string, ReadyPost>(), queue = open.values();
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (const p of queue) {
      const account = accounts.get(p.account)!;
      const ready = await readyPost(read, p, account.network, sources.get(p.id), avoid(account.brand), similar.get(p.id) ?? 0);
      if (!profiles) ready.checks.push(readyCheck("avoided", "unknown", "The brand profile could not be read."));
      result.set(p.id, ready);
      await breathe();
    }
  }));
  const failed = open.filter(p => result.get(p.id)!.checks.some(({ result }) => result === "unknown")).length;
  if (failed) new Logger("ReadyChecks").warn(`Checks that could not run: ${failed} of ${open.length} posts`);
  return open.map(p => result.get(p.id)!);
}

export interface SendGate {
  /** Why Veyra may not send this post. Null when it may. */
  problem: string | null;
  label: boolean;
}
/** The blocking checks alone, for an approval and again right before sending. The caller checks the source. */
export async function sendGate(topics: Topics, p: Delivery, network: Network): Promise<SendGate> {
  const stop = (problem: string): SendGate => ({ problem, label: false });
  const fix = limitChecks(network, p.text).find(({ result }) => result === "fix");
  if (fix) return stop(fix.text);
  if (!p.attachment && !p.production && p.source?.kind !== "Video") return { problem: null, label: false };
  const media = await mediaOf(topics, p);
  if (!media) return stop("The media could not be read, so its AI label is not known.");
  const label = media.label === "on";
  return label && network !== "instagram" ? stop("This network cannot receive the AI label from Veyra.") : { problem: null, label };
}
