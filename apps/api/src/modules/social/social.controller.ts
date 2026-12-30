import {
  BadRequestException,
  Body,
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
import { EventEmitter2 } from "@nestjs/event-emitter";
import { experimentResults } from "./experiments";
import { draftFor, findMatches } from "./ideas";
import { timingSafeEqual } from "node:crypto";
import { revokeApproval } from "./vault";
import { PlannerStorage } from "./storage";
export { PlannerStorage } from "./storage";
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

import { changeBoard, InvalidPlan } from "./board";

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
    private events: EventEmitter2,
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
  private async matches(b: SocialBoard) {
    if (!b.ideas?.some((i) => i.status === "pending")) return [];
    const [active, archived] = await Promise.all([
      this.topics.list(),
      this.topics.list(true),
    ]);
    return findMatches(b, active, archived);
  }
  private async view(
    b: SocialBoard,
    includeMatches = true,
  ): Promise<SocialView> {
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
      ...(b.experiments?.length ? { results: experimentResults(b) } : {}),
      ...(includeMatches && b.ideas?.length
        ? { matches: await this.matches(b) }
        : {}),
      live:
        !!process.env.VEYRA_SOCIAL_OWNER_KEY &&
        this.storage.durable &&
        process.env.VEYRA_SOCIAL_LIVE === "yes",
      durable: this.storage.durable,
      model: this.storage.durable ? this.ai.options().pairs[0] : undefined,
    };
  }
  private async visuals(topic: string) {
    if (
      typeof topic !== "string" ||
      !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(topic) ||
      !(await this.topics.list()).some((t) => t.id === topic)
    )
      throw new BadRequestException();
    return ((await this.topics.listMedia(topic)) ?? []).filter(
      (a) => a.mime !== "audio/wav" && !a.generated,
    );
  }
  @Post("media")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async media(
    @Headers("authorization") auth: string | undefined,
    @Body() body: { topic: string; asset?: string },
  ) {
    authorize(auth);
    const assets = await this.visuals(body?.topic);
    if (body.asset === undefined) return JsonResponse.Ok(assets);
    const asset = assets.find((a) => a.id === body.asset);
    if (!asset) throw new BadRequestException();
    const data = await this.topics.readMediaBytes(body.topic, asset.id);
    if (!data) throw new BadRequestException();
    return JsonResponse.Ok({
      mime: asset.mime,
      base64: data.toString("base64"),
    });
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
    const c = body?.change;
    const targets: string[] = [];
    if (c?.op === "edit" || c?.op === "measure" || c?.op === "record")
      targets.push("Post:" + c.id);
    if (c?.op === "reply" || c?.op === "resolveReply")
      targets.push("Conversation:" + c.id);
    if (c?.op === "reconcile")
      targets.push("Post:" + c.id, "Post:" + c.receiptId);
    if (c?.op === "toggle") targets.push("Account:" + c.id);
    if (
      (c?.op === "schedule" || c?.op === "pause" || c?.op === "cancel") &&
      Array.isArray(c.ids)
    )
      for (const id of c.ids) targets.push("Post:" + id);
    this.storage.assertFresh(b, body?.version, targets);
    try {
      const next = changeBoard(
        b,
        body.change,
        (await this.view(b, false)).stale,
      );
      if (c.op === "plan" && c.attachment) {
        const assets = await this.visuals(c.attachment.topic);
        if (
          !assets.some((a) => a.id === c.attachment?.asset) ||
          (c.source && c.source.topic !== c.attachment.topic)
        )
          throw new InvalidPlan(
            "Choose an image or video from the same topic.",
          );
      }
      const draft = c.op === "acceptIdea" ? draftFor(next, c.id) : undefined;
      if (draft && this.topics.titleValidationError?.(draft.title))
        throw new InvalidPlan("Check the topic title.");
      const view = await this.view(next, false);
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
      await this.storage.save(
        next,
        b,
        draft
          ? {
              topic: draft,
              insertMemory: async () => {
                if (
                  c.op === "acceptIdea" &&
                  (await this.matches(b)).some(
                    (m) => m.idea === c.id && m.exact,
                  )
                )
                  throw new InvalidPlan(
                    "This title already exists in the library. Edit the idea first.",
                  );
                return this.topics.insert(draft);
              },
            }
          : undefined,
      );
      if (draft) this.events.emit("topic.created", { id: draft.id });
      return JsonResponse.Ok(
        this.storage.durable || next.ideas?.length
          ? await this.view(await this.storage.read())
          : view,
      );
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
