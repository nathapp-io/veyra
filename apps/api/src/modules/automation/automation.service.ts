import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { AiOptions, AiPair, AutomationInput, AutomationTerms, BrandAutomation, PickWait, StudioOutgoingInput, StudioPrepare, TopicPick } from "@veyra/contracts";
import { studioCanonical, type StudioRun } from "../topics/studio-store";
import type { StudioPrepareService } from "../topics/studio-prepare";
import type { TopicStore } from "../topics/topic-store";
import { choiceOf } from "../reminders/reminder-rules";
import { DAY, dayStart, endOf, holdOf, MAX_DAYS, MAX_PER_DAY, standingState, underStanding, unansweredTwice, writingLeft, type AutomaticRun, type Pick, type StandingConsent } from "./standing";

type Ai = { options(): AiOptions };
/** Every kind of text a branded draft may send, as the review of a single run names it. */
export const AUTOMATIC_INPUTS: StudioOutgoingInput[] = ["topic", "source-excerpts", "preferences", "intermediate-text", "example-wish", "answer-wish", "brand-profile"];

/**
 * Whether a run that Veyra started may send its next AI request. "held" waits
 * without changing the run. "ended" needs the creator's usual consent.
 */
export async function standingOf(store: TopicStore, ai: Ai, run: StudioRun, now: number): Promise<"on" | "held" | "ended"> {
  if (!underStanding(run) || !writingLeft(run)) return "on";
  const row = (await store.listStanding()).find(({ brandId }) => brandId === run.auto!.brandId);
  // A brand turned off and on again has a new consent, which this run is not part of.
  if (row?.consentId !== run.auto!.consentId || !same(run.preparation?.provider, row.provider)) return "ended";
  const { state } = standingState(row, now, ai.options().pairs[0], AUTOMATIC_INPUTS);
  return state === "on" ? "on" : state === "paused" ? "held" : "ended";
}

export interface AutomationOptions {
  now?: () => number;
  intervalMs?: number;
}

/** Starts drafts for picked topics, never more than a creator agreed to. */
export class AutomationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AutomationService.name);
  private readonly now: () => number;
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private stopping = false;

  constructor(private readonly store: TopicStore, private readonly ai: Ai, private readonly prepare: StudioPrepareService, private readonly options: AutomationOptions = {}) {
    this.now = options.now ?? Date.now;
  }
  onModuleInit() {
    this.timer = setInterval(() => {
      void this.tick().catch(() => { if (!this.stopping) this.logger.error("Automatic drafting unavailable; retrying"); });
    }, this.options.intervalMs ?? 60_000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await this.active?.catch(() => undefined);
  }

  private get provider(): AiPair | undefined {
    return this.ai.options().pairs[0];
  }
  private month() {
    return dayStart(this.now()) - 29 * DAY;
  }
  private hold(brandId: string, standing: StandingConsent[], runs: AutomaticRun[]) {
    return holdOf(brandId, standing, runs, this.now(), this.provider, AUTOMATIC_INPUTS);
  }

  /** One look for work. Ticks never overlap in one process. */
  async tick(): Promise<void> {
    if (this.stopping || this.active) return;
    this.active = this.look();
    try { await this.active; } finally { this.active = undefined; }
  }
  private async look() {
    let standing = await this.store.listStanding();
    if (standing.length === 0) return;
    const runs = await this.store.listAutomaticRuns(this.month());
    // Requests for post versions count too. One under way says nothing yet.
    const asked = [...runs, ...(await this.store.listTopicPosts()).filter(({ state, sentAt }) => sentAt !== null && state !== "sending")
      .map(({ brandId, sentAt, unanswered }) => ({ brandId, startedAt: sentAt!, unanswered }))];
    for (const row of standing) {
      if (row.paused || !unansweredTwice(row, asked)) continue;
      await this.store.changeStanding(row.brandId, now => now && now.consentId === row.consentId && now.resumedAt === row.resumedAt ? { ...now, paused: true } : now);
      this.logger.warn(`Automatic work paused for brand ${row.brandId}: two requests without an answer`);
    }
    standing = await this.store.listStanding();
    for (const pick of await this.store.listPicks()) {
      if (this.stopping) return;
      const hold = this.hold(pick.brandId, standing, runs);
      // These two concern every brand, so no later pick can start either.
      if (hold === "full" || hold === "turn") return;
      if (hold === null && await this.start(pick, standing.find(({ brandId }) => brandId === pick.brandId)!)) return;
    }
  }
  /** Whether the topic is still untouched: active, without a run and without saved work. */
  private async untouched(topicId: string) {
    const scope = await this.store.readStudioScope(topicId);
    return scope && !scope.archived && !scope.heads.Post && !scope.heads.Video && !await this.store.readRunMeta(topicId) ? scope : null;
  }
  /** The same preparation a creator would review. Null when nothing can be written from. */
  private async prepared(topicId: string, brandId: string): Promise<StudioPrepare | null> {
    const scope = await this.untouched(topicId);
    if (!scope || scope.topic.brandId !== brandId) return null;
    const prepared = await this.prepare.prepareStudio({ topicId, topic: scope.topic } as Parameters<StudioPrepareService["prepareStudio"]>[0]).catch((error: unknown) => {
      // One topic that cannot be prepared must not hold back the others.
      if (error instanceof BadRequestException) return null;
      throw error;
    });
    if (!prepared) return null;
    if (prepared.brand?.id === brandId && prepared.provider && !prepared.blockers.some(({ code }) => code === "evidence" || code === "setup-required")) return prepared;
    this.prepare.discard(prepared.token);
    return null;
  }
  private async start({ topicId, brandId }: Pick, row: StandingConsent): Promise<boolean> {
    try {
      const prepared = await this.prepared(topicId, brandId);
      if (!prepared) return false;
      const { start, preparation } = await this.prepare.consumeConsent({ consent: true, requestId: randomUUID(), token: prepared.token }, { topicId });
      this.prepare.discard(prepared.token);
      if (!same(preparation.provider, row.provider) || preparation.disclosure.inputs.some(input => !row.inputs.includes(input))) return false;
      const { consentId, confirmedAt } = row;
      const run = await this.store.startAutomatic({ ...start, topicId, preparation, // The runner asks for the consent itself before every request, so its end can still be moved.
        consent: { ...start.consent, expiresAt: this.now() + MAX_DAYS * DAY },
        auto: { brandId, consentId, confirmedAt, startedAt: this.now() } }, this.month(),
        (standing, runs) => standing.some(item => item.brandId === brandId && item.consentId === consentId) && this.hold(brandId, standing, runs) === null);
      if (!run || "conflict" in run) return false;
      this.logger.log(`Automatic draft started: topic ${topicId}, run ${run.runId}`);
      return true;
    } catch (error) {
      // The topic changed between the look and the start. The next look sees it as it is.
      if (error instanceof ConflictException || error instanceof NotFoundException) return false;
      throw error;
    }
  }

  terms(): AutomationTerms {
    return { ...this.prepare.terms(), inputs: [...AUTOMATIC_INPUTS] };
  }
  async list(): Promise<BrandAutomation[]> {
    const runs = await this.store.listAutomaticRuns(this.month()), today = dayStart(this.now());
    return (await this.store.listStanding()).map(row => {
      const own = runs.filter(run => run.brandId === row.brandId), started = own.filter(run => run.startedAt >= today);
      const requests = (list: AutomaticRun[]) => list.reduce((sum, run) => sum + run.requests, 0);
      const state = standingState(row, this.now(), this.provider, AUTOMATIC_INPUTS);
      return { brandId: row.brandId, state: state.state as BrandAutomation["state"], pause: "pause" in state ? state.pause : null, perDay: row.perDay, until: row.until,
        confirmedAt: new Date(row.confirmedAt).toISOString(), provider: { ...row.provider }, today: started.length, requestsToday: requests(started),
        requestsMonth: requests(own.filter(run => run.startedAt >= this.month())), ...(choiceOf(row, this.now()) ? { reminders: true as const } : {}) };
    });
  }
  /** Records the agreement exactly as it was shown, or refuses. */
  async agree(brandId: string, body: unknown): Promise<BrandAutomation[]> {
    const input = agreement(body);
    const endsAt = endOf(input.until, this.now());
    if (endsAt === null) throw new BadRequestException();
    if (!same(this.provider, input.provider) || studioCanonical([...input.inputs].sort()) !== studioCanonical([...AUTOMATIC_INPUTS].sort())) throw new ConflictException();
    const now = this.now();
    // A change keeps the consent that waiting drafts belong to. After an end or a turn-off it is a new one.
    if (!await this.store.changeStanding(brandId, row => ({ brandId, consentId: row && row.endsAt > now ? row.consentId : randomUUID(), confirmedAt: now, perDay: input.perDay, until: input.until, endsAt,
      provider: { provider: input.provider.provider, modelId: input.provider.modelId }, inputs: [...AUTOMATIC_INPUTS], paused: false, resumedAt: now,
      // Another model needs its own review for reminders.
      ...(row?.reminders && row.endsAt > now && same(row.provider, input.provider) ? { reminders: row.reminders } : {}) }))) throw new NotFoundException();
    return this.list();
  }
  async resume(brandId: string): Promise<BrandAutomation[]> {
    let found = false;
    await this.store.changeStanding(brandId, row => { found = row !== null; return row && { ...row, paused: false, resumedAt: this.now() }; });
    if (!found) throw new ConflictException();
    return this.list();
  }
  async off(brandId: string): Promise<BrandAutomation[]> {
    await this.store.changeStanding(brandId, () => null);
    return this.list();
  }
  /** Consents go first, so nothing new starts while the unfinished runs are stopped. */
  async stopAll(): Promise<BrandAutomation[]> {
    for (const { brandId } of await this.store.listStanding()) await this.store.changeStanding(brandId, () => null);
    let stopped = 0;
    for (const { topicId, runId, unfinished, status, archived } of await this.store.listAutomaticRuns(this.month())) {
      if (!unfinished || status === "stopped" || archived) continue;
      // A finishing step may change the version meanwhile.
      for (let attempt = 0; attempt < 5; attempt++) {
        const run = await this.store.readRunMeta(topicId, runId);
        if (!run || run.status === "stopped" || !underStanding(run)) break;
        const result = await this.store.stopRun(topicId, runId, run.version);
        if (result && !("conflict" in result)) { stopped++; break; }
      }
    }
    this.logger.log(`All automatic work stopped: ${stopped} runs`);
    return this.list();
  }

  async pick(topicId: string): Promise<TopicPick> {
    const scope = await this.store.readStudioScope(topicId);
    if (!scope) throw new NotFoundException();
    const brandId = scope.topic.brandId;
    if (!brandId || !await this.untouched(topicId)) return { available: false, picked: false, waits: null };
    if (!(await this.store.listPicks()).some(pick => pick.topicId === topicId)) return { available: true, picked: false, waits: null };
    return { available: true, picked: true, waits: await this.waits(topicId, brandId) };
  }
  private async waits(topicId: string, brandId: string): Promise<PickWait> {
    const hold = this.hold(brandId, await this.store.listStanding(), await this.store.listAutomaticRuns(this.month()));
    if (hold === "off" || hold === "paused" || hold === "ended") return hold;
    const prepared = await this.prepared(topicId, brandId);
    if (!prepared) return "source";
    this.prepare.discard(prepared.token);
    return hold ?? "turn";
  }
  async setPick(topicId: string, picked: boolean): Promise<TopicPick> {
    const scope = await this.store.readStudioScope(topicId);
    if (!scope) throw new NotFoundException();
    if (picked && (!scope.topic.brandId || !await this.untouched(topicId))) throw new ConflictException();
    if (!await this.store.setPick(topicId, picked ? scope.topic.brandId! : null)) throw new ConflictException();
    return this.pick(topicId);
  }
}

const same = (a: AiPair | null | undefined, b: AiPair) => a?.provider === b.provider && a.modelId === b.modelId;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
function agreement(body: unknown): AutomationInput {
  if (!record(body) || Object.keys(body).sort().join() !== "confirmed,inputs,perDay,provider,until" || body.confirmed !== true ||
      !Number.isInteger(body.perDay) || (body.perDay as number) < 1 || (body.perDay as number) > MAX_PER_DAY || typeof body.until !== "string" ||
      !record(body.provider) || Object.keys(body.provider).sort().join() !== "modelId,provider" || Object.values(body.provider).some(value => typeof value !== "string") ||
      !Array.isArray(body.inputs) || body.inputs.length > 20 || body.inputs.some(value => typeof value !== "string")) throw new BadRequestException();
  return body as unknown as AutomationInput;
}
