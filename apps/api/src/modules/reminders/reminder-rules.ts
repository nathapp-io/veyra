import type { Delivery, Network } from "@veyra/contracts";
import { DAY, dayStart, type StandingConsent } from "../automation/standing";

const MINUTE = 60_000;
/** An approval has to stand this long before anything is sent. */
export const AFTER_APPROVAL = 5 * MINUTE;
/** A request this old belongs to a process that is gone. */
export const LOST_REQUEST = 10 * MINUTE;
/** Telegram tells of a due reminder for this long. */
export const TELL_DUE = DAY;
export const MAX_ACCOUNTS = 6;
/** Requests a day for one brand. */
export const MAX_POSTS_A_DAY = 10;
export const DAYS_AHEAD = 14;
/** Networks that take a post without an image or a video. */
export const TEXT_NETWORKS: readonly Network[] = ["x", "facebook"];

/** What a brand's consent adds for its approved Posts. Absent while this is off. */
export interface ReminderChoice {
  /** New each time the level is turned on, so an older approval never revives. */
  id: string;
  since: number;
  accounts: string[];
  hour: number;
  perWeek: number;
}
/** What became of one topic's approved Post. A topic is used once. */
export interface TopicPosts {
  topicId: string;
  brandId: string;
  /** The choice that was on at the approval. */
  choiceId: string | null;
  revisionId: string | null;
  approvedAt: number | null;
  skipped: boolean;
  /**
   * "answered" has its texts and no posts yet. "done" has posts. "failed" had
   * no usable answer. "dropped" was overtaken, and nobody has to look at it.
   */
  state: "waiting" | "sending" | "answered" | "done" | "failed" | "dropped";
  sentAt: number | null;
  unanswered: boolean;
  /** Kept only until the posts exist. */
  answer: { copy: string; title: string; texts: { account: string; text: string | null }[] } | null;
}
export interface ReminderStore {
  listTopicPosts(): Promise<TopicPosts[]>;
  /**
   * Changes one record in one step, serialized with consents and approvals.
   * Undefined leaves it alone, null removes it. Answers the record as it is then.
   */
  changeTopicPosts(topicId: string, change: (row: TopicPosts | null, state: { standing: StandingConsent[]; all: TopicPosts[] }) => TopicPosts | null | undefined): Promise<TopicPosts | null>;
}

/** The choice of a brand that holds now, or null. A pause keeps it and sends nothing. */
export function choiceOf(row: StandingConsent | undefined, now: number): ReminderChoice | null {
  return row?.reminders && row.endsAt > now ? row.reminders : null;
}
export const emptyRecord = (topicId: string, brandId: string): TopicPosts =>
  ({ topicId, brandId, choiceId: null, revisionId: null, approvedAt: null, skipped: false, state: "waiting", sentAt: null, unanswered: false, answer: null });
/** The record after an approval, or undefined when the approval changes nothing. */
export function approvedRecord(row: TopicPosts | null, topicId: string, brandId: string | undefined, revisionId: string, standing: StandingConsent[], now: number): TopicPosts | undefined {
  const choice = choiceOf(standing.find(item => item.brandId === brandId), now);
  if (!brandId || !choice || (row && row.state !== "waiting")) return undefined;
  return { ...(row ?? emptyRecord(topicId, brandId)), brandId, choiceId: choice.id, revisionId, approvedAt: now };
}

const weekStart = (day: number) => {
  // 1 January 1970 was a Thursday.
  const days = Math.round((day + 8 * 60 * MINUTE) / DAY);
  return day - ((days + 3) % 7) * DAY;
};
/** The first free day from tomorrow at the agreed hour, or null within two weeks. */
export function freeTime(posts: readonly Pick<Delivery, "account" | "state" | "at">[], account: string, { hour, perWeek }: Pick<ReminderChoice, "hour" | "perWeek">, now: number): string | null {
  const taken = posts.filter(p => p.account === account && (p.state === "scheduled" || p.state === "recorded")).map(p => dayStart(Date.parse(p.at)));
  for (let i = 1; i <= DAYS_AHEAD; i++) {
    const day = dayStart(now) + i * DAY, week = weekStart(day);
    if (!taken.includes(day) && taken.filter(other => other >= week && other < week + 7 * DAY).length < perWeek) return timeOn(day, hour);
  }
  return null;
}
const timeOn = (day: number, hour: number) => new Date(day + hour * 60 * MINUTE).toISOString();
/** Shown on a draft that found no free day. */
export const tomorrow = (hour: number, now: number): string => timeOn(dayStart(now) + DAY, hour);
