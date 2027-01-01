import { randomUUID } from "node:crypto";
import { ConflictException, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { Account, AiOptions, AiPair, BrandProfile, BrandReminders, Delivery, RemindersInput, RemindersView, RemindersWaiting, SocialBoard, Topic, TopicReminders } from "@veyra/contracts";
import { AUTOMATIC_INPUTS } from "../automation/automation.service";
import { dayStart, standingState, type StandingConsent } from "../automation/standing";
import { brandNameKey } from "../brands/brand-profile";
import type { NoticeItem } from "../notices/notice-rules";
import { changeBoard, InvalidPlan } from "../social/board";
import { readyPosts } from "../social/ready";
import { isCurrent } from "../social/sources";
import type { PlannerStorage } from "../social/storage";
import { versionFacts, versionsPrompt, versionsRules, versionTexts } from "../social/versions";
import type { TopicStore } from "../topics/topic-store";
import { AFTER_APPROVAL, choiceOf, emptyRecord, freeTime, LOST_REQUEST, MAX_ACCOUNTS, MAX_POSTS_A_DAY, TELL_DUE, TEXT_NETWORKS, tomorrow, type ReminderChoice, type TopicPosts } from "./reminder-rules";

type Ai = { options(): AiOptions };
type Board = Pick<PlannerStorage, "read" | "save" | "close">;
export interface RemindersOptions {
  complete: (request: AiPair & { prompt: string }) => Promise<unknown>;
  /** False without a database or an owner key. Nothing is offered or done then. */
  enabled: boolean;
  now?: () => number;
  intervalMs?: number;
}
const fromTopic = (p: Delivery, topicId: string) => [p.source?.topic, p.production?.topic, p.attachment?.topic].some(id => id?.toLowerCase() === topicId);
const usable = (account: Account, brand: string) => account.brand === brand && !account.paused && TEXT_NETWORKS.includes(account.network);
const isText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;

/** Turns an approved Post into planned posts. It sets reminders and never publishes. */
export class RemindersService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RemindersService.name);
  private readonly now: () => number;
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private stopping = false;

  constructor(private readonly store: TopicStore, private readonly board: Board, private readonly ai: Ai, private readonly options: RemindersOptions) {
    this.now = options.now ?? Date.now;
  }
  onModuleInit() {
    if (!this.options.enabled) return;
    this.timer = setInterval(() => {
      void this.tick().catch(() => { if (!this.stopping) this.logger.error("Automatic reminders unavailable; retrying"); });
    }, this.options.intervalMs ?? 60_000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await this.active?.catch(() => undefined);
    await this.board.close();
  }

  private get provider(): AiPair | undefined {
    return this.ai.options().pairs[0];
  }
  private stateOf(row: StandingConsent | undefined) {
    return standingState(row, this.now(), this.provider, AUTOMATIC_INPUTS).state;
  }
  private choice(standing: StandingConsent[], brandId: string | undefined): ReminderChoice | null {
    return choiceOf(standing.find(row => row.brandId === brandId), this.now());
  }
  /** The approval's own choice still holds, whatever was turned off and on since. */
  private holds(standing: StandingConsent[], row: TopicPosts) {
    return row.choiceId !== null && this.choice(standing, row.brandId)?.id === row.choiceId;
  }
  private mayAsk(standing: StandingConsent[], row: TopicPosts) {
    return this.holds(standing, row) && this.stateOf(standing.find(({ brandId }) => brandId === row.brandId)) === "on";
  }
  private accountsOf(board: SocialBoard, profile: BrandProfile | undefined, choice: ReminderChoice | null): Account[] {
    const brand = profile && board.brands.find(name => brandNameKey(name) === brandNameKey(profile.name));
    return brand === undefined ? [] : (choice?.accounts ?? []).flatMap(id => board.accounts.find(account => account.id === id && usable(account, brand)) ?? []);
  }

  /** One look for work. Ticks never overlap in one process. */
  async tick(): Promise<void> {
    if (!this.options.enabled || this.stopping || this.active) return;
    this.active = this.look();
    try { await this.active; } finally { this.active = undefined; }
  }
  private async look() {
    const rows = await this.store.listTopicPosts(), now = this.now();
    for (const { topicId, state, sentAt } of rows) {
      if (state === "answered") await this.apart(topicId, () => this.place(topicId));
      // Whether it was billed is unknown, so it is never sent again.
      if (state === "sending" && sentAt! <= now - LOST_REQUEST)
        await this.store.changeTopicPosts(topicId, row => row?.state === "sending" && row.sentAt === sentAt ? { ...row, state: "failed" } : undefined);
    }
    const due = rows.filter(row => row.state === "waiting" && !row.skipped && row.revisionId !== null && row.approvedAt! <= now - AFTER_APPROVAL)
      .sort((a, b) => a.approvedAt! - b.approvedAt! || a.topicId.localeCompare(b.topicId));
    if (due.length === 0) return;
    const standing = await this.store.listStanding();
    for (const row of due) if (!this.stopping && this.mayAsk(standing, row) && await this.apart(row.topicId, () => this.prepare(row))) return;
  }
  /** A record that cannot be handled now must not hold back the others. */
  private async apart<T>(topicId: string, work: () => Promise<T>): Promise<T | undefined> {
    try {
      return await work();
    } catch (error) {
      // The kind only: a message could repeat a title or an answer.
      this.logger.warn(`Topic ${topicId} could not be prepared for Social: ${error instanceof Error ? error.constructor.name : typeof error}`);
      return undefined;
    }
  }

  /** Sends the one request for a topic. False when this topic cannot use its turn. */
  private async prepare(row: TopicPosts): Promise<boolean> {
    const { topicId, brandId } = row, revisionId = row.revisionId!;
    const topic = (await this.store.list()).find(({ id }) => id.toLowerCase() === topicId);
    const board = await this.board.read();
    // Overtaken before anything was sent. A later approval starts again.
    if (!topic || topic.brandId !== brandId || board.posts.some(p => fromTopic(p, topicId)) || !await isCurrent(this.store, { topic: topicId, kind: "Post", revision: revisionId })) {
      await this.store.changeTopicPosts(topicId, now => now?.state === "waiting" && now.revisionId === revisionId ? null : undefined);
      return false;
    }
    const profile = (await this.store.listBrands()).find(({ id }) => id === brandId);
    const accounts = this.accountsOf(board, profile, this.choice(await this.store.listStanding(), brandId));
    const copy = await this.textOf(topicId, revisionId), at = this.now();
    // Nobody to write for. Kept, it would be sent by surprise once an account comes back.
    if (!profile || accounts.length === 0 || copy === null) {
      await this.store.changeTopicPosts(topicId, now => now?.state === "waiting" && now.revisionId === revisionId ? null : undefined);
      return false;
    }
    // Two processes may look in the same millisecond, so only the change itself says who won.
    let claimed = false;
    await this.store.changeTopicPosts(topicId, (now, { standing, all }) => {
      claimed = now?.state === "waiting" && !now.skipped && now.revisionId === revisionId && this.mayAsk(standing, now) &&
      !all.some(other => other.state === "sending" && other.sentAt! > at - LOST_REQUEST) &&
      all.filter(other => other.brandId === brandId && other.sentAt !== null && other.sentAt >= dayStart(at)).length < MAX_POSTS_A_DAY;
      return claimed ? { ...now!, state: "sending", sentAt: at } : undefined;
    });
    if (!claimed) return false;
    let answer: unknown, unanswered = false;
    try {
      answer = await this.options.complete({ ...this.provider!, prompt: versionsPrompt(topic.title, copy, accounts, profile) });
    } catch {
      unanswered = true;
    }
    const texts = unanswered ? null : versionTexts(answer, accounts.length);
    const kept = await this.store.changeTopicPosts(topicId, (now, { standing }) => now?.state !== "sending" || now.sentAt !== at ? undefined
      // Turned off meanwhile, so nobody waits for this answer.
      : !this.holds(standing, now) ? { ...now, state: "dropped" }
      : texts ? { ...now, state: "answered", answer: { copy, title: topic.title, texts: accounts.map(({ id }, i) => ({ account: id, text: texts[i]! })) } }
      : { ...now, state: "failed", unanswered });
    this.logger.log(`Post versions for topic ${topicId}: ${kept?.state === "answered" ? "answered" : unanswered ? "no answer" : kept?.state ?? "gone"}`);
    if (kept?.state === "answered") await this.place(topicId);
    return true;
  }
  private async textOf(topicId: string, revisionId: string): Promise<string | null> {
    const view = await this.store.readRevisions(topicId, "Post");
    return view && "history" in view ? view.history.find(({ revision }) => revision.id === revisionId)?.revision.text ?? null : null;
  }

  /** Plans the stored answer. Another change to the board makes it look again, without a new request. */
  private async place(topicId: string): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = (await this.store.listTopicPosts()).find(item => item.topicId === topicId);
      if (row?.state !== "answered") return;
      const close = (state: "done" | "dropped" | "failed") => this.store.changeTopicPosts(topicId, now => now?.state === "answered" && now.sentAt === row.sentAt ? { ...now, state, answer: null } : undefined);
      const board = await this.board.read();
      // Saved before a crash, or planned by hand meanwhile.
      if (board.posts.some(p => fromTopic(p, topicId))) { await close("done"); return; }
      const choice = this.choice(await this.store.listStanding(), row.brandId);
      if (choice?.id !== row.choiceId || !await isCurrent(this.store, { topic: topicId, kind: "Post", revision: row.revisionId! })) { await close("dropped"); return; }
      const profile = (await this.store.listBrands()).find(({ id }) => id === row.brandId);
      let planned: SocialBoard | null;
      try {
        planned = await this.plan(board, row, choice!, new Set(this.accountsOf(board, profile, choice!).map(({ id }) => id)));
      } catch (error) {
        if (!(error instanceof InvalidPlan)) throw error;
        // The board refuses these texts, and trying again would not change that.
        await close("failed"); return;
      }
      if (!planned) { await close("dropped"); return; }
      try {
        await this.board.save(planned, board);
      } catch (error) {
        if (error instanceof ConflictException) continue;
        throw error;
      }
      await close("done");
      const own = planned.posts.filter(p => fromTopic(p, topicId));
      this.logger.log(`Posts planned for topic ${topicId}: ${own.filter(p => p.state === "scheduled").length} reminders, ${own.filter(p => p.state === "draft").length} drafts`);
      return;
    }
  }
  /** The board with one post for each text. Each is checked against those before it. */
  private async plan(board: SocialBoard, row: TopicPosts, choice: ReminderChoice, open: ReadonlySet<string>): Promise<SocialBoard | null> {
    const now = this.now(), at = new Date(now).toISOString(), { copy, title, texts } = row.answer!;
    const variants = texts.flatMap(({ account, text }) => text !== null && open.has(account) ? [{ account, text, at: tomorrow(choice.hour, now) }] : []);
    if (variants.length === 0) return null;
    const source = { topic: row.topicId, kind: "Post" as const, revision: row.revisionId! };
    const made = changeBoard(board, { op: "plan", title, source, variants, schedule: false }, [], new Date(now));
    const fresh = made.posts.slice(0, variants.length), left = texts.length - variants.length;
    let next: SocialBoard = { ...made, posts: made.posts.slice(variants.length) };
    for (const variant of variants) {
      const post = structuredClone(fresh.find(({ account }) => account === variant.account)!);
      post.auto = { at };
      const note = (action: string) => post.history.push({ at, action });
      note("Prepared by Veyra");
      if (left) note(`${left} of ${texts.length} accounts got no version`);
      const time = freeTime(next.posts, post.account, choice, now);
      if (time) post.at = time;
      const [ready] = (await readyPosts(this.store, { ...next, posts: [post, ...next.posts] }, { stale: [], unread: [] })).filter(({ id }) => id === post.id);
      const reasons = ready!.checks.filter(({ result }) => result !== "fine").map(({ check }) => `check “${check}”`);
      if (versionFacts(copy, post.text).lost.length) reasons.push("a link is missing");
      if (!time) reasons.push("no free day in two weeks");
      next = { ...next, posts: [post, ...next.posts] };
      if (reasons.length === 0) try {
        next = changeBoard(next, { op: "schedule", ids: [post.id] }, [], new Date(now));
        // Veyra set this reminder, so nobody has read the post yet.
        next.posts.find(({ id }) => id === post.id)!.auto = { at };
        continue;
      } catch (error) {
        if (!(error instanceof InvalidPlan)) throw error;
        reasons.push(error.message);
      }
      note("Left as a draft: " + reasons.join(", "));
    }
    return { ...next, version: board.version + 1 };
  }

  /** What the topic page says about its own Post. Counts only. */
  async topic(topicId: string): Promise<TopicReminders> {
    const scope = this.options.enabled ? await this.store.readStudioScope(topicId) : null;
    const none: TopicReminders = { accounts: 0, skipped: false, state: null };
    if (!scope) return none;
    const standing = await this.store.listStanding(), choice = this.choice(standing, scope.topic.brandId);
    const row = (await this.store.listTopicPosts()).find(item => item.topicId === topicId);
    if (row && row.state !== "waiting") return { ...none, state: "sent" };
    if (!choice || scope.archived) return none;
    const board = await this.board.read();
    if (board.posts.some(p => fromTopic(p, topicId))) return none;
    const profile = (await this.store.listBrands()).find(({ id }) => id === scope.topic.brandId);
    return { accounts: this.accountsOf(board, profile, choice).length, skipped: row?.skipped ?? false, state: row?.revisionId && row.choiceId === choice.id ? "waiting" : null };
  }
  async skip(topicId: string, skipped: boolean): Promise<TopicReminders> {
    const scope = this.options.enabled ? await this.store.readStudioScope(topicId) : null;
    if (!scope) throw new NotFoundException();
    const { brandId } = scope.topic;
    const row = brandId ? await this.store.changeTopicPosts(topicId, (row, { standing }) =>
      this.choice(standing, brandId) && (!row || row.state === "waiting") ? { ...(row ?? emptyRecord(topicId, brandId)), skipped } : undefined) : null;
    if (row?.state !== "waiting" || row.skipped !== skipped) throw new ConflictException();
    return this.topic(topicId);
  }

  async view(): Promise<RemindersView> {
    const provider = this.provider ?? null, prompt = versionsRules(true), perDay = MAX_POSTS_A_DAY;
    if (!this.options.enabled) return { provider, prompt, perDay, brands: [], failed: [] };
    const [board, profiles, standing, rows, topics] = [await this.board.read(), await this.store.listBrands(), await this.store.listStanding(), await this.store.listTopicPosts(), await this.store.list()];
    const today = dayStart(this.now());
    const brands = board.brands.map((brand): BrandReminders => {
      const profile = profiles.find(({ name }) => brandNameKey(name) === brandNameKey(brand));
      const row = standing.find(({ brandId }) => brandId === profile?.id), state = this.stateOf(row), choice = profile ? this.choice(standing, profile.id) : null;
      return { brand, missing: !profile ? "profile" : state === "on" ? null : "draft-only", on: !!choice, paused: !!choice && state !== "on", ...(row && state !== "ended" ? { until: row.until } : {}),
        accounts: (choice?.accounts ?? []).filter(id => board.accounts.some(account => account.id === id && account.brand === brand)), hour: choice?.hour ?? 20, perWeek: choice?.perWeek ?? 3,
        today: rows.filter(({ brandId, sentAt }) => brandId === profile?.id && sentAt !== null && sentAt >= today).length };
    });
    return { provider, prompt, perDay, brands, failed: this.failed(rows, board, topics).map(({ topicId, brandId }) =>
      ({ topic: topicId, title: topics.find(({ id }) => id === topicId)!.title, brand: profiles.find(({ id }) => id === brandId)?.name ?? "" })) };
  }
  private failed(rows: TopicPosts[], board: SocialBoard, topics: Topic[]) {
    return rows.filter(({ state, topicId }) => state === "failed" && topics.some(({ id }) => id === topicId) && !board.posts.some(p => fromTopic(p, topicId)));
  }
  /** Records the choices exactly as they were shown, or refuses. */
  async change(body: unknown): Promise<RemindersView> {
    const input = record(body) ? body : {}, keys = Object.keys(input).sort().join();
    if (!this.options.enabled) throw new InvalidPlan("Automatic reminders need a database and the social owner key.");
    if (input.op === "dismiss" && keys === "op,topic" && isText(input.topic, 60)) {
      const topicId = input.topic.toLowerCase();
      if (!(await this.store.listTopicPosts()).some(row => row.topicId === topicId)) throw new InvalidPlan("Refresh first.");
      await this.store.changeTopicPosts(topicId, row => row?.state === "failed" ? { ...row, state: "dropped" } : undefined);
      return this.view();
    }
    const profile = isText(input.brand, 120) ? (await this.store.listBrands()).find(({ name }) => brandNameKey(name) === brandNameKey(input.brand as string)) : undefined;
    if (input.op === "off" && keys === "brand,op") {
      if (profile) await this.store.changeStanding(profile.id, row => { if (!row) return row; const { reminders: _, ...rest } = row; return rest; });
      return this.view();
    }
    if (input.op !== "agree" || keys !== "accounts,brand,confirmed,hour,op,perWeek,provider" || input.confirmed !== true) throw new InvalidPlan("Check your choices.");
    const { accounts, hour, perWeek, provider, brand } = input as unknown as RemindersInput;
    const board = await this.board.read();
    if (!board.brands.includes(brand) || !profile) throw new InvalidPlan("Create a brand profile with this name first.");
    if (!Array.isArray(accounts) || accounts.length < 1 || accounts.length > MAX_ACCOUNTS || new Set(accounts).size !== accounts.length ||
        !accounts.every(id => board.accounts.some(account => account.id === id && account.brand === brand && TEXT_NETWORKS.includes(account.network)))) throw new InvalidPlan(`Choose 1 to ${MAX_ACCOUNTS} accounts on X or Facebook.`);
    if (!Number.isInteger(hour) || hour < 8 || hour > 21 || !Number.isInteger(perWeek) || perWeek < 1 || perWeek > 7) throw new InvalidPlan("Choose an hour from 8:00 to 21:00 and 1 to 7 posts a week.");
    const pair = this.provider;
    if (!pair || !record(provider) || provider.provider !== pair.provider || provider.modelId !== pair.modelId) throw new InvalidPlan("The AI model changed. Read the agreement again.");
    let agreed = false;
    await this.store.changeStanding(profile.id, row => {
      if (!row || this.stateOf(row) !== "on") return row;
      agreed = true;
      const old = choiceOf(row, this.now());
      return { ...row, reminders: { id: old?.id ?? randomUUID(), since: old?.since ?? this.now(), accounts: [...accounts], hour, perWeek } };
    });
    if (!agreed) throw new InvalidPlan("Turn on Draft only for this brand first.");
    return this.view();
  }

  /** What waits in Social. Empty until the level was turned on once. */
  private async open() {
    const empty = { due: [] as { post: Delivery; since: number }[], drafts: [] as Delivery[], changed: [] as { post: Delivery; since: number }[], unsure: [] as { post: Delivery; since: number }[], failed: [] as TopicPosts[] };
    if (!this.options.enabled) return empty;
    const standing = await this.store.listStanding(), rows = await this.store.listTopicPosts(), now = this.now();
    if (rows.length === 0 && !standing.some(row => choiceOf(row, now))) return empty;
    const board = await this.board.read(), profiles = await this.store.listBrands();
    const since = new Map(profiles.flatMap(({ id, name }) => { const choice = this.choice(standing, id); return choice ? [[brandNameKey(name), choice.since] as const] : []; }));
    const brands = new Map(board.accounts.map(({ id, brand }) => [id, brandNameKey(brand)]));
    const result = { ...empty, drafts: board.posts.filter(p => p.auto && !p.auto.read && p.state === "draft"), failed: this.failed(rows, board, await this.store.list()) };
    for (const post of board.posts) {
      const on = since.get(brands.get(post.account) ?? "");
      if (post.state !== "scheduled" || post.dispatch || Date.parse(post.at) > now || (on === undefined && !post.auto)) continue;
      const item = { post, since: post.auto ? 0 : on! };
      const current = post.source ? await isCurrent(this.store, post.source, post.production?.cut?.job).catch(() => null) : true;
      (current === null ? result.unsure : current ? result.due : result.changed).push(item);
    }
    return result;
  }
  async waiting(): Promise<RemindersWaiting> {
    const { due, drafts, changed, unsure, failed } = await this.open();
    return { due: due.length, drafts: drafts.length + changed.length + unsure.length, failed: failed.length };
  }
  /** What Telegram may tell. `unsure` holds what a post would be once its source can be read again. */
  async notices(): Promise<{ items: NoticeItem[]; unsure: NoticeItem[] }> {
    const { due, drafts, changed, unsure, failed } = await this.open(), oldest = this.now() - TELL_DUE;
    const item = (kind: NoticeItem["kind"], subject: string, mark = ""): NoticeItem => ({ key: [kind, subject, mark].join("|"), kind, subject });
    const told = (kind: NoticeItem["kind"], list: { post: Delivery; since: number }[]) =>
      list.filter(({ post, since }) => Date.parse(post.at) >= Math.max(oldest, since)).map(({ post }) => item(kind, post.id, post.at));
    return {
      items: [...told("due", due), ...drafts.map(({ id }) => item("unread", id)), ...told("unread", changed), ...failed.map(({ topicId }) => item("unwritten", topicId))],
      unsure: [...told("due", unsure), ...told("unread", unsure)],
    };
  }
}
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
