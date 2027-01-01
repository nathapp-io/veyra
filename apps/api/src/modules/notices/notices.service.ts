import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, HttpException, HttpStatus, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { AiOptions, TelegramNotices, TelegramTest } from "@veyra/contracts";
import { AUTOMATIC_INPUTS } from "../automation/automation.service";
import type { TopicStore } from "../topics/topic-store";
import { consentItems, EXAMPLE_TEXT, noticeText, planNotice, settleNotice, SOCIAL_KINDS, TEST_TEXT, topicItems, turnedOn, type NoticeItem, type NoticeState } from "./notice-rules";
import type { TelegramClient } from "./telegram-client";

const TEST_GAP = 10_000;

export interface NoticesOptions {
  now?: () => number;
  intervalMs?: number;
  /** What waits in Social. */
  social?: () => Promise<{ items: NoticeItem[]; unsure: NoticeItem[] }>;
}

/** Tells the creator in numbers what began to wait. It sends and never listens. */
export class NoticesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NoticesService.name);
  private readonly now: () => number;
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private stopping = false;
  /** A restart gives refused settings another chance. */
  private fresh = true;
  private testedAt = -Infinity;

  constructor(private readonly store: TopicStore, private readonly ai: { options(): AiOptions }, private readonly client: TelegramClient | null, private readonly options: NoticesOptions = {}) {
    this.now = options.now ?? Date.now;
  }
  onModuleInit() {
    if (!this.client) return;
    this.timer = setInterval(() => {
      void this.tick().catch(() => { if (!this.stopping) this.logger.error("Telegram notices unavailable; retrying"); });
    }, this.options.intervalMs ?? 60_000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await this.active?.catch(() => undefined);
  }

  /** Everything that waits now. Fails as a whole, so a partial read never looks like finished work. */
  private async items(): Promise<NoticeItem[]> {
    // Topics second, so one archived in between is simply gone from both.
    const rows = await this.store.progress();
    const formats = new Map((await this.store.list()).map(({ id, format }) => [id, format]));
    const standing = await this.store.listStanding();
    return [
      ...rows.flatMap(row => formats.has(row.id) ? topicItems(formats.get(row.id)!, row) : []),
      ...consentItems(standing, this.now(), this.ai.options().pairs[0], AUTOMATIC_INPUTS),
    ];
  }

  /** Social apart from the rest, so trouble there never silences the studio's own notices. */
  private async social(): Promise<{ items: NoticeItem[]; unsure: NoticeItem[] } | null> {
    try {
      return await this.options.social?.() ?? { items: [], unsure: [] };
    } catch {
      this.logger.warn("What waits in Social could not be read");
      return null;
    }
  }

  /** One look. Ticks never overlap in one process. */
  async tick(): Promise<void> {
    if (!this.client || this.stopping || this.active) return;
    this.active = this.look(this.client);
    try { await this.active; } finally { this.active = undefined; }
  }
  private async look(client: TelegramClient) {
    if (!await this.store.readNotices()) return;
    const social = await this.social(), items = [...await this.items(), ...social?.items ?? []], id = randomUUID(), now = this.now(), { fresh } = this;
    const open = new Set(social?.unsure.map(({ key }) => key));
    const unsure = (key: string) => social ? open.has(key) : SOCIAL_KINDS.some(kind => key.startsWith(kind + "|"));
    const state = await this.store.changeNotices(state => state && planNotice(fresh && state.problem === "refused" ? { ...state, problem: null, retry: null } : state, items, now, id, unsure));
    this.fresh = false;
    if (state?.claim?.id !== id) return;
    const keys = new Set(state.claim.keys);
    const sent = await client.send(noticeText(items.filter(({ key }) => keys.has(key))));
    await this.store.changeNotices(state => state?.claim?.id === id ? settleNotice(state, sent, this.now()) : state);
    if (sent.ok) this.logger.log(`Telegram notice sent: ${keys.size} items`);
    else this.logger.warn(`Telegram notice not sent: ${sent.problem}`);
  }

  private view(state: NoticeState | null): TelegramNotices {
    return { state: !this.client ? "unset" : state ? "on" : "off", problem: this.client && state ? state.problem : null, example: EXAMPLE_TEXT };
  }
  async read(): Promise<TelegramNotices> {
    return this.view(await this.store.readNotices());
  }
  async change(body: unknown): Promise<TelegramNotices> {
    const shape = body !== null && typeof body === "object" && !Array.isArray(body) ? JSON.stringify(Object.entries(body).sort()) : "";
    if (shape === '[["on",false]]') return this.view(await this.store.changeNotices(() => null));
    if (shape !== '[["confirmed",true],["on",true]]') throw new BadRequestException();
    if (!this.client) throw new ConflictException();
    const social = await this.options.social?.(), items = [...await this.items(), ...social?.items ?? [], ...social?.unsure ?? []];
    return this.view(await this.store.changeNotices(state => state ?? turnedOn(items, this.now())));
  }
  /** Sends one fixed text. It also lifts a refusal once the settings work again. */
  async test(): Promise<TelegramTest> {
    if (!this.client) throw new ConflictException();
    const now = this.now();
    if (now - this.testedAt < TEST_GAP) throw new HttpException("Too many tests", HttpStatus.TOO_MANY_REQUESTS);
    this.testedAt = now;
    // Storage that is down fails here, before anything was sent.
    await this.store.readNotices();
    const sent = await this.client.send(TEST_TEXT);
    const state = await this.store.changeNotices(state => state && (sent.ok ? { ...state, problem: null, retry: null } : sent.problem === "refused" ? { ...state, problem: sent.problem } : state));
    return { sent: sent.ok, problem: sent.ok ? null : sent.problem, notices: this.view(state) };
  }
}
