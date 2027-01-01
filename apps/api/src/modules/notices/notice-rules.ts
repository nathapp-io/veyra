import type { AiPair, Format, StudioOutgoingInput, TelegramProblem, TopicProgress } from "@veyra/contracts";
import { DAY, dayStart, standingState, type StandingConsent } from "../automation/standing";

const MINUTE = 60_000;
/** Something has to wait this long before it counts. */
export const SETTLE = 5 * MINUTE;
export const APART = 30 * MINUTE;
const LONGEST_RETRY = 60 * MINUTE;
/** A claim this old belongs to a process that is gone. */
const STALE_CLAIM = 2 * MINUTE;

export type NoticeKind = "example" | "draft" | "stopped" | "cut" | "paused" | "ending" | "due" | "unread" | "unwritten";
/** The kinds that come from Social. */
export const SOCIAL_KINDS: readonly NoticeKind[] = ["due", "unread", "unwritten"];
/** One thing that waits. The key holds ids and versions, never a title. */
export interface NoticeItem {
  key: string;
  kind: NoticeKind;
  /** Items of one subject count once, such as a Post and a script of one topic. */
  subject: string;
}
/** Stored only while notices are on. */
export interface NoticeState {
  confirmedAt: number;
  items: Record<string, { seen: number; told: boolean }>;
  sentAt: number | null;
  /** What one process is sending now. */
  claim: { id: string; at: number; keys: string[] } | null;
  problem: TelegramProblem | null;
  retry: { at: number; tries: number } | null;
}
export interface NoticeStore {
  /** Null while notices are off. */
  readNotices(): Promise<NoticeState | null>;
  /** Replaces the state in one step, serialized over the installation. Null turns notices off. */
  changeNotices(change: (state: NoticeState | null) => NoticeState | null): Promise<NoticeState | null>;
}

/**
 * What a topic asks of the creator, without what follows from their own clicks.
 * The Review page has the same rules in review/waiting.ts; one set of rows
 * tests both.
 */
export function topicItems(format: Format, row: TopicProgress): NoticeItem[] {
  const kinds = (["Post", "Video"] as const).filter(kind => format === "Both" || format === kind);
  const missing = kinds.filter(kind => !row[kind]);
  const { run, Video } = row;
  const found: NoticeItem[] = [];
  // The version moves with every step, and the generation only when work is redone.
  const generation = run?.mark?.split(".")[0] ?? "";
  const add = (kind: NoticeKind, mark: string) => found.push({ key: [kind, row.id, mark].join("|"), kind, subject: row.id });
  if (run?.example) add("example", generation);
  else if (run) {
    const drafted = { Post: run.post, Video: run.video };
    const live = run.status === "queued" || run.status === "running";
    const ready = run.status === "review" ? missing.filter(kind => drafted[kind])
      : live && kinds.every(kind => drafted[kind]) ? missing.filter(kind => kind === "Post") : [];
    for (const kind of ready) add("draft", kind + generation);
    if ((run.status === "blocked" || run.status === "failed") && !(run.held && !missing.length)) add("stopped", generation);
  }
  if (kinds.includes("Video") && Video?.status === "Approved" && !Video.needsReview && Video.cut?.status === null) add("cut", Video.cut.id);
  return found;
}
/** Brands that stopped by themselves, or are about to. */
export function consentItems(standing: StandingConsent[], now: number, provider: AiPair | null | undefined, inputs: readonly StudioOutgoingInput[]): NoticeItem[] {
  return standing.flatMap((row): NoticeItem[] => {
    const { state } = standingState(row, now, provider, inputs), subject = row.brandId;
    if (state === "paused") return [{ key: ["paused", subject, row.consentId, row.resumedAt].join("|"), kind: "paused", subject }];
    // A consent agreed for a few days only is no news to the one who agreed.
    return state === "on" && row.endsAt - now < 3 * DAY && row.endsAt - row.confirmedAt > 3 * DAY
      ? [{ key: ["ending", subject, row.until].join("|"), kind: "ending", subject }] : [];
  });
}

/** From 22:00 to 08:00 in Malaysia. */
export function quiet(now: number): boolean {
  const time = now - dayStart(now);
  return time >= 22 * 60 * MINUTE || time < 8 * 60 * MINUTE;
}

const names: [NoticeKind, one: string, many: string | null][] = [
  ["due", "post to put out", "posts to put out"],
  ["example", "example to check", "examples to check"],
  ["draft", "draft to read", "drafts to read"],
  ["stopped", "stopped draft", "stopped drafts"],
  ["cut", "cut to review", "cuts to review"],
  ["unread", "post draft to check", "post drafts to check"],
  ["unwritten", "Post without versions", "Posts without versions"],
  ["paused", "Automatic work is paused", null],
  ["ending", "Automatic work ends soon", null],
];
export function noticeText(items: Pick<NoticeItem, "kind" | "subject">[]): string {
  const lines = names.flatMap(([kind, one, many]) => {
    const count = new Set(items.filter(item => item.kind === kind).map(item => item.subject)).size;
    return count === 0 ? [] : [many === null ? one : `${count} ${count === 1 ? one : many}`];
  });
  return ["Veyra is waiting for you", ...lines, "", "Open Review in Veyra"].join("\n");
}
export const EXAMPLE_TEXT = noticeText([{ kind: "example", subject: "a" }, { kind: "draft", subject: "b" }, { kind: "draft", subject: "c" }]);
export const TEST_TEXT = "This is a test message from Veyra. Telegram notices can reach you here.";

/** What already waits when notices are turned on is not news. */
export const turnedOn = (items: NoticeItem[], now: number): NoticeState => ({
  confirmedAt: now, sentAt: null, claim: null, problem: null, retry: null,
  items: Object.fromEntries(items.map(({ key }) => [key, { seen: now, told: true }])),
});
/**
 * Brings the record up to date with a complete list of what waits, and claims
 * a message under `id` when one is due.
 */
export function planNotice(state: NoticeState, items: NoticeItem[], now: number, id: string, unsure: (key: string) => boolean = () => false): NoticeState {
  const listed = new Set(items.map(({ key }) => key));
  // What could not be read is neither told nor forgotten, or it would be told twice.
  const held = Object.entries(state.items).filter(([key]) => !listed.has(key) && unsure(key));
  const known = Object.fromEntries([...held, ...items.map(({ key }) => [key, state.items[key] ?? { seen: now, told: false }] as const)]);
  const claim = state.claim && state.claim.at > now - STALE_CLAIM ? state.claim : null;
  // Nothing is left to tell, so a message that could not be sent no longer matters.
  const settled = state.problem === "unreachable" && Object.values(known).every(({ told }) => told);
  const next = { ...state, items: known, claim, ...(settled ? { problem: null, retry: null } : {}) };
  if (claim || state.problem === "refused" || quiet(now) || (state.retry && state.retry.at > now) || (state.sentAt !== null && now - state.sentAt < APART)) return next;
  const keys = Object.entries(known).filter(([key, { seen, told }]) => !told && listed.has(key) && (key.startsWith("due|") || now - seen >= SETTLE)).map(([key]) => key);
  return keys.length ? { ...next, claim: { id, at: now, keys } } : next;
}

export type Sent = { ok: true } | { ok: false; problem: TelegramProblem; /** As long as Telegram asks, in ms. */ after?: number };
/** Records what became of a claimed message. */
export function settleNotice(state: NoticeState, sent: Sent, now: number): NoticeState {
  if (sent.ok) {
    const told = new Set(state.claim?.keys);
    return { ...state, claim: null, problem: null, retry: null, sentAt: now,
      items: Object.fromEntries(Object.entries(state.items).map(([key, item]) => [key, told.has(key) ? { ...item, told: true } : item])) };
  }
  const tries = (state.retry?.tries ?? 0) + 1;
  const wait = Math.max(sent.after ?? 0, Math.min(LONGEST_RETRY, MINUTE * 2 ** Math.min(tries - 1, 6)));
  return { ...state, claim: null, problem: sent.problem, retry: { at: now + wait, tries } };
}
