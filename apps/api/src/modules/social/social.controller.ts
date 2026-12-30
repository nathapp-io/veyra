import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Post,
  UnauthorizedException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { timingSafeEqual } from "node:crypto";
import { revokeApproval } from "./vault";
import { Pool } from "pg";
import type {
  SocialBoard,
  SocialChange,
  Source,
  SocialView,
  AiPair,
} from "@veyra/contracts";
import { TOPIC_STORE, type TopicStore } from "../topics/topic-store";
import { AiService } from "../ai/ai.service";
import { createStudioCompletion } from "../ai/studio-writing";
import { requirePostgresUrl, topicSchemaFromUrl } from "../../config/topics";
import { emptyBoard, changeBoard, InvalidPlan } from "./board";

export class PlannerStorage {
  private memory = emptyBoard();
  private pool?: Pool;
  private table = "";
  constructor(url?: string) {
    if (url !== undefined) {
      const checked = requirePostgresUrl(url);
      const schema = topicSchemaFromUrl(checked) ?? "public";
      this.table = '"' + schema.replaceAll('"', '""') + '"."SocialBoard"';
      this.pool = new Pool({ connectionString: checked, max: 2 });
      this.pool.on("error", () => {
        /* Next query surfaces a sanitized failure. */
      });
    }
  }
  get durable() {
    return !!this.pool;
  }
  async close() {
    await this.pool?.end();
  }
  async read(): Promise<SocialBoard> {
    if (!this.pool) return structuredClone(this.memory);
    try {
      return (
        (
          await this.pool.query(
            "SELECT document FROM " + this.table + " WHERE id=1",
          )
        ).rows[0]?.document ?? emptyBoard()
      );
    } catch {
      throw new ServiceUnavailableException();
    }
  }
  async save(next: SocialBoard) {
    if (!this.pool) {
      if (this.memory.version !== next.version - 1)
        throw new ConflictException();
      this.memory = structuredClone(next);
      return;
    }
    const sql =
      next.version === 1
        ? "INSERT INTO " +
          this.table +
          " (id,version,document) VALUES(1,$1,$2) ON CONFLICT DO NOTHING"
        : "UPDATE " +
          this.table +
          " SET version=$1, document=$2 WHERE id=1 AND version=$1::int-1";
    const result = await this.pool
      .query(sql, [next.version, next])
      .catch(() => {
        throw new ServiceUnavailableException();
      });
    if (result.rowCount !== 1) throw new ConflictException();
  }
}
export function authorize(
  header: string | undefined,
  key = process.env.VEYRA_SOCIAL_OWNER_KEY,
) {
  if (key === undefined && !process.env.VEYRA_DATABASE_URL) return;
  if (!key) throw new UnauthorizedException();
  const actual = Buffer.from(header ?? ""),
    expected = Buffer.from("Bearer " + key);
  if (
    !/^[!-~]{32,256}$/.test(key) ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  )
    throw new UnauthorizedException();
}

@Controller("social")
export class SocialController {
  private storage = new PlannerStorage(process.env.VEYRA_DATABASE_URL);
  constructor(
    @Inject(TOPIC_STORE) private topics: TopicStore,
    private ai: AiService,
  ) {}
  async onModuleDestroy() {
    await this.storage.close();
  }
  private async current(s: Source) {
    if (
      s.captionRevision &&
      !(await this.current({
        topic: s.topic,
        kind: "Post",
        revision: s.captionRevision,
      }))
    )
      return false;
    const view = await this.topics.readRevisions(s.topic, s.kind);
    const head = view && "history" in view ? view.history[0] : undefined;
    return (
      !!head &&
      head.revision.id === s.revision &&
      head.editorial?.status === "Approved" &&
      !head.needsReview
    );
  }
  private async view(b: SocialBoard): Promise<SocialView> {
    const stale: string[] = [];
    const checked = new Map<string, boolean>();
    for (const p of b.posts) {
      if (!p.source || p.state === "cancelled" || p.state === "recorded")
        continue;
      const key = JSON.stringify(p.source);
      if (!checked.has(key)) checked.set(key, await this.current(p.source));
      if (!checked.get(key)) stale.push(p.id);
    }
    return {
      ...b,
      stale,
      live:
        !!process.env.VEYRA_SOCIAL_OWNER_KEY &&
        this.storage.durable &&
        process.env.VEYRA_SOCIAL_LIVE === "yes",
      durable: this.storage.durable,
      model: this.storage.durable ? this.ai.options().pairs[0] : undefined,
    };
  }
  @Get()
  @Header("Cache-Control", "no-store")
  async read(@Headers("authorization") auth?: string) {
    authorize(auth);
    return JsonResponse.Ok(await this.view(await this.storage.read()));
  }
  @Post()
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async change(
    @Headers("authorization") auth: string | undefined,
    @Body() body: { version: number; change: SocialChange },
  ) {
    authorize(auth);
    const b = await this.storage.read();
    if (body?.version !== b.version) throw new ConflictException();
    try {
      const next = changeBoard(b, body.change, (await this.view(b)).stale);
      const view = await this.view(next);
      if (
        body.change.op === "plan" &&
        view.stale.some((id) => !b.posts.some((p) => p.id === id))
      )
        throw new InvalidPlan("Select a current approved revision.");
      // Invalidate first. A concurrent writer may force a fresh approval,
      // but a restored snapshot must never revive a cancelled delivery.
      for (const prior of b.posts) {
        if (
          prior.dispatch?.state === "queued" &&
          !next.posts.find((row) => row.id === prior.id)?.dispatch
        ) {
          try {
            revokeApproval(prior.dispatch.approval);
          } catch {
            throw new ServiceUnavailableException();
          }
        }
      }
      await this.storage.save(next);
      return JsonResponse.Ok(view);
    } catch (e) {
      if (e instanceof InvalidPlan) return JsonResponse.Error(422, e.message);
      throw e;
    }
  }
  @Post("suggest")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async suggest(
    @Headers("authorization") auth: string | undefined,
    @Body() body: { model: AiPair; prompt: string; confirmed: boolean },
  ) {
    authorize(auth);
    if (!this.storage.durable) throw new ServiceUnavailableException();
    if (
      body?.confirmed !== true ||
      typeof body.prompt !== "string" ||
      !body.prompt.trim() ||
      body.prompt.length > 12000 ||
      !body.model
    )
      throw new BadRequestException();
    try {
      const result = (await createStudioCompletion(this.ai)({
        provider: body.model.provider,
        modelId: body.model.modelId,
        prompt: body.prompt,
      })) as { text?: string; toolCalls?: unknown; stopReason?: string };
      if (
        result.toolCalls ||
        typeof result.text !== "string" ||
        !result.text.trim() ||
        result.text.length > 8000 ||
        result.stopReason !== "stop"
      )
        throw new Error();
      return JsonResponse.Ok({ text: result.text });
    } catch {
      throw new ServiceUnavailableException();
    }
  }
}
