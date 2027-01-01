import type { AiPair, AutomationPause, StudioOutgoingInput } from "@veyra/contracts";
import type { StudioResult, StudioRun, StudioRunOutline, StudioStartInput } from "../topics/studio-store";
import type { ReminderChoice, ReminderStore } from "../reminders/reminder-rules";
import { studioActiveSteps, studioPendingExample } from "../topics/studio-store";

export const DAY = 86_400_000;
const MALAYSIA = 8 * 3_600_000;
export const MAX_UNSAVED = 5;
export const MAX_DAYS = 90;
export const MAX_PER_DAY = 10;
/** What the runner reports when the AI did not answer, for whatever reason. */
export const NO_ANSWER = "Uncertain billable result; renew consent";

/** One creator's lasting agreement for one brand. No row means Off. */
export interface StandingConsent {
  brandId: string;
  consentId: string;
  confirmedAt: number;
  perDay: number;
  /** The last day it holds, in Malaysia. */
  until: string;
  endsAt: number;
  provider: AiPair;
  inputs: StudioOutgoingInput[];
  /** Set when two runs in a row got no answer. */
  paused: boolean;
  /** Runs started before this no longer count towards a pause. */
  resumedAt: number;
  /** What happens to approved Posts. Absent in a consent for drafts only. */
  reminders?: ReminderChoice;
}
export interface Pick {
  topicId: string;
  brandId: string;
}
/** How a run says that Veyra started it. */
export interface AutomaticOrigin {
  brandId: string;
  consentId: string;
  confirmedAt: number;
  startedAt: number;
}
/** What the limits need to know about one run that Veyra started. */
export interface AutomaticRun extends AutomaticOrigin {
  topicId: string;
  runId: string;
  status: StudioRun["status"];
  /** An AI request is still to come, and nothing waits for the creator. */
  writing: boolean;
  /** The text is not finished, whoever has to act next. */
  unfinished: boolean;
  /** Stopped because the AI did not answer. */
  unanswered: boolean;
  requests: number;
  saved: boolean;
  archived: boolean;
}

/** Midnight in Malaysia, which has no daylight saving time. */
export const dayStart = (now: number): number => Math.floor((now + MALAYSIA) / DAY) * DAY - MALAYSIA;
/** The moment a consent ends, or null for a date that is not allowed. */
export function endOf(until: string, now: number): number | null {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(until) ? Date.parse(until) : NaN;
  if (Number.isNaN(day) || new Date(day).toISOString().slice(0, 10) !== until) return null;
  const end = day + DAY - MALAYSIA;
  return end > now && end <= dayStart(now) + (MAX_DAYS + 1) * DAY ? end : null;
}

const same = (a: AiPair, b: AiPair | null | undefined) => a.provider === b?.provider && a.modelId === b.modelId;
/** Whether a consent holds now. Another model or a new kind of text needs a new one. */
export function standingState(row: StandingConsent | undefined, now: number, provider: AiPair | null | undefined, inputs: readonly StudioOutgoingInput[]):
  { state: "off" | "on" | "ended" } | { state: "paused"; pause: AutomationPause } {
  if (!row) return { state: "off" };
  if (row.endsAt <= now) return { state: "ended" };
  if (!same(row.provider, provider) || inputs.some(input => !row.inputs.includes(input))) return { state: "paused", pause: "changed" };
  return row.paused ? { state: "paused", pause: "unanswered" } : { state: "on" };
}

/** The run still lives on the consent Veyra started it with. A creator's own renewal replaces that. */
export const underStanding = (run: StudioRun): boolean => run.auto !== undefined && run.consent.inputDigest === run.auto.inputDigest;
export function writingLeft(run: Only<StudioRun, "topic" | "steps">): boolean {
  const done = new Set(studioActiveSteps(run as StudioRun).filter(step => step.state === "done").map(step => step.stage));
  const { format } = run.topic;
  return !done.has("brief") || (format !== "Video" && !done.has("post")) || (format !== "Post" && !done.has("storyboard"));
}
type Only<T, K extends keyof T> = { [P in K]: T[P] };

/** The outline of an automatic run, without its text. */
export type AutomaticOutline = StudioRunOutline & Only<StudioRun, "runId" | "topicId" | "topic" | "reason" | "auto">;
export function automaticRun(outline: AutomaticOutline, saved: boolean, archived: boolean): AutomaticRun {
  const run = outline as unknown as StudioRun;
  const { inputDigest, ...origin } = run.auto!;
  const unfinished = underStanding(run) && writingLeft(run);
  const live = run.status === "queued" || run.status === "running";
  return { ...origin, topicId: run.topicId, runId: run.runId, status: run.status, unfinished,
    writing: live && unfinished && studioPendingExample(run) === null,
    unanswered: run.status === "blocked" && underStanding(run) && run.reason === NO_ANSWER,
    requests: run.steps.reduce((sum, step) => sum + (step.billable && step.consentDigest === inputDigest ? step.attempts : 0), 0),
    saved, archived };
}

export type Hold = "off" | "paused" | "ended" | "limit" | "full" | "turn";
/**
 * Why a picked topic cannot start now, or null when it can. Both stores ask
 * this again under their lock, so two processes never start one draft too many.
 */
export function holdOf(brandId: string, standing: StandingConsent[], runs: AutomaticRun[], now: number, provider: AiPair | null | undefined, inputs: readonly StudioOutgoingInput[]): Hold | null {
  const stateOf = (id: string) => standingState(standing.find(row => row.brandId === id), now, provider, inputs).state;
  const state = stateOf(brandId);
  if (state !== "on") return state;
  const row = standing.find(item => item.brandId === brandId)!;
  if (runs.filter(run => run.brandId === brandId && run.startedAt >= dayStart(now)).length >= row.perDay) return "limit";
  if (runs.filter(run => !run.saved && !run.archived && run.status !== "stopped").length >= MAX_UNSAVED) return "full";
  // A run of a paused brand writes nothing, so it holds nobody back.
  return runs.some(run => run.writing && !run.archived && stateOf(run.brandId) === "on") ? "turn" : null;
}
/** Two requests of any kind in a row without an answer, counted since the creator last continued. */
export function unansweredTwice(row: StandingConsent, runs: Only<AutomaticRun, "brandId" | "startedAt" | "unanswered">[]): boolean {
  const last = runs.filter(run => run.brandId === row.brandId && run.startedAt > row.resumedAt)
    .sort((a, b) => b.startedAt - a.startedAt).slice(0, 2);
  return last.length === 2 && last.every(run => run.unanswered);
}

export interface AutomationStore extends ReminderStore {
  listStanding(): Promise<StandingConsent[]>;
  /** Replaces one consent in one step. Null removes it. False when the brand is gone. */
  changeStanding(brandId: string, change: (row: StandingConsent | null) => StandingConsent | null): Promise<boolean>;
  /** Oldest first. Picks for a brand the topic no longer has are left out. */
  listPicks(): Promise<Pick[]>;
  /** Picks a topic for the brand it has, or clears the pick. False when it has another brand or none. */
  setPick(topicId: string, brandId: string | null): Promise<boolean>;
  /** Runs Veyra started since then, and older ones that are not stopped. */
  listAutomaticRuns(since: number): Promise<AutomaticRun[]>;
  /**
   * Starts one run and uses up its pick, unless `allowed` refuses the state it
   * is given. Starts and consent changes are serialized over the installation.
   */
  startAutomatic(input: StudioStartInput & { topicId: string; auto: AutomaticOrigin }, since: number,
    allowed: (standing: StandingConsent[], runs: AutomaticRun[]) => boolean): Promise<StudioResult>;
}
