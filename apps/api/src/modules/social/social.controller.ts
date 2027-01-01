import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Logger,
  Post,
  UnauthorizedException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { approved, produce, validateCut } from "./video";
import { experimentResults } from "./experiments";
import { draftFor, findMatches } from "./ideas";
import { mediaImport } from "../topics/topics.controller";
import { createHash, timingSafeEqual } from "node:crypto";
import { revokeApproval } from "./vault";
import { PlannerStorage } from "./storage";
export { PlannerStorage } from "./storage";
import type {
  Topic,
  VideoEdit,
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
import { PostVersions } from "./versions";
import { mediaOf, readyPosts } from "./ready";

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
  private async current(s: Source, job?: string, active?: ReadonlySet<string>) {
    if (
      s.captionRevision &&
      !(await this.current({
        topic: s.topic,
        kind: "Post",
        revision: s.captionRevision,
      }))
    )
      return false;
    if (job) {
      const cut = await approved(this.topics, s.topic, active);
      return cut?.job === job && cut.revision === s.revision;
    }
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
  private async stale(posts: SocialBoard["posts"], activeIds?: Set<string>) {
    const { stale, failure } = await this.sources(posts, activeIds);
    if (failure) throw failure.error;
    return stale;
  }
  /** One source that cannot be read is named on its own posts only. */
  private async sources(posts: SocialBoard["posts"], activeIds?: Set<string>) {
    const sources = new Map<
      string,
      { source: Source; job?: string; ids: string[] }
    >();
    for (const p of posts) {
      if (!p.source || p.state === "cancelled" || p.state === "recorded")
        continue;
      const job = p.production?.cut?.job;
      const key = JSON.stringify([p.source, job]);
      const group = sources.get(key) ?? {
        source: p.source,
        job,
        ids: [] as string[],
      };
      group.ids.push(p.id);
      sources.set(key, group);
    }
    const groups = [...sources.values()];
    const active = activeIds ?? (groups.some((g) => g.job)
      ? new Set((await this.topics.list()).map((t) => t.id))
      : undefined);
    const stale = new Set<string>(),
      unread = new Set<string>();
    let failure: { error: unknown } | undefined;
    // Bound concurrent revision projections to leave pool capacity for other requests.
    const queue = groups.values();
    await Promise.all(
      Array.from({ length: Math.min(4, groups.length) }, async () => {
        for (const { source, job, ids } of queue) {
          const known = await this.current(source, job, active).catch(
            (error: unknown) => {
              failure ??= { error };
              return null;
            },
          );
          if (!known)
            for (const id of ids) (known === null ? unread : stale).add(id);
        }
      }),
    );
    const ids = (found: Set<string>) =>
      posts.filter((p) => found.has(p.id)).map((p) => p.id);
    return { stale: ids(stale), unread: ids(unread), failure };
  }
  private async view(b: SocialBoard): Promise<SocialView> {
    const linked = new Set(b.posts.flatMap(p => p.production ? [p.production.topic] : []));
    const active = linked.size ? await this.topics.list() : [];
    const stale = await this.stale(b.posts, new Set(active.map(t => t.id)));
    return {
      ...b,
      ...(linked.size ? {
        productionTitles: Object.fromEntries(active.filter(t => linked.has(t.id)).map(t => [t.id,t.title])),
      } : {}),
      stale,
      ...(b.experiments?.length ? { results: experimentResults(b) } : {}),
      ...(b.ideas?.length ? { matches: await this.matches(b) } : {}),
      live:
        !!process.env.VEYRA_SOCIAL_OWNER_KEY &&
        this.storage.durable &&
        process.env.VEYRA_SOCIAL_LIVE === "yes",
      durable: this.storage.durable,
      model: this.storage.durable ? this.ai.options().pairs[0] : undefined,
    };
  }
  private async visuals(topic: string, includeMotion = false) {
    if (
      typeof topic !== "string" ||
      !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(topic) ||
      !(await this.topics.list()).some((t) => t.id === topic)
    )
      throw new BadRequestException();
    return ((await this.topics.listMedia(topic)) ?? []).filter(
      (a) => a.mime !== "audio/wav" && (includeMotion || !a.generated),
    );
  }
  private uploads = new Map<
    string,
    { data: Buffer; until: number; complete?: Promise<unknown> }
  >();
  @Post("upload")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async upload(
    @Headers("authorization") auth: string | undefined,
    @Body()
    body: {
      topic: string;
      digest: string;
      offset: number;
      chunk: string;
      size: number;
      name: string;
      rights: string;
      approved: boolean;
    },
  ) {
    authorize(auth);
    if (
      !body ||
      body.approved !== true ||
      typeof body.name !== "string" ||
      body.name.length > 120 ||
      typeof body.rights !== "string" ||
      body.rights.length > 500 ||
      typeof body.digest !== "string" ||
      !/^[0-9a-f]{64}$/.test(body.digest) ||
      !Number.isSafeInteger(body.size) ||
      body.size < 1 ||
      body.size > 10485760 ||
      !Number.isSafeInteger(body.offset) ||
      body.offset < 0 ||
      typeof body.chunk !== "string" ||
      body.chunk.length > 1400000
    )
      throw new BadRequestException();
    await this.visuals(body.topic);
    const key = JSON.stringify([
      body.topic,
      body.digest,
      body.size,
      body.name,
      body.rights,
    ]);
    for (const [k, item] of this.uploads)
      if (item.until < Date.now()) this.uploads.delete(k);
    const entry = this.uploads.get(key) ?? {
      data: Buffer.alloc(0),
      until: 0,
      complete: undefined,
    };
    if (
      !this.uploads.has(key) &&
      (this.uploads.size >= 100 ||
        [...this.uploads.values()].filter((x) => !x.complete).length >= 4)
    )
      throw new ServiceUnavailableException();
    const bytes = Buffer.from(body.chunk, "base64");
    if (
      bytes.toString("base64") !== body.chunk ||
      !bytes.length ||
      bytes.length > 1048576 ||
      body.offset + bytes.length > body.size
    )
      throw new BadRequestException();
    if (!entry.complete && body.offset === entry.data.length)
      entry.data = Buffer.concat([entry.data, bytes]);
    entry.until = Date.now() + 15 * 60000;
    if (!entry.complete && entry.data.length === body.size) {
      if (
        createHash("sha256").update(entry.data).digest("hex") !== body.digest
      ) {
        this.uploads.delete(key);
        throw new BadRequestException();
      }
      const input = mediaImport({
        approved: true,
        mime: "video/mp4",
        name: body.name,
        rights: body.rights,
        base64: entry.data.toString("base64"),
      });
      entry.complete = this.topics.importMedia(body.topic, input).catch((e) => {
        this.uploads.delete(key);
        throw e;
      });
      entry.data = Buffer.alloc(0);
    }
    this.uploads.set(key, entry);
    return JsonResponse.Ok(
      entry.complete
        ? { offset: body.size, file: await entry.complete }
        : { offset: entry.data.length },
    );
  }
  @Post("video")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async video(
    @Headers("authorization") auth: string | undefined,
    @Body() body: { id: string; edit: VideoEdit },
  ) {
    authorize(auth);
    const p = (await this.storage.read()).posts.find((p) => p.id === body?.id);
    if (!p?.production) throw new BadRequestException();
    try {
      return JsonResponse.Ok(
        await produce(this.topics, p.production.topic, body.edit),
      );
    } catch (e) {
      if (e instanceof InvalidPlan) return JsonResponse.Error(422, e.message);
      throw e;
    }
  }
  @Post("media")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async media(
    @Headers("authorization") auth: string | undefined,
    @Body() body: { topic: string; asset?: string; catalog?: boolean },
  ) {
    authorize(auth);
    const assets = await this.visuals(
      body?.topic,
      body?.catalog === true && body.asset === undefined,
    );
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
  /** What is fine, to look at or to fix in every open post. */
  @Get("ready")
  @Header("Cache-Control", "no-store")
  async ready(@Headers("authorization") auth?: string) {
    authorize(auth);
    const b = await this.storage.read();
    return JsonResponse.Ok(
      await readyPosts(
        this.topics,
        b,
        await this.sources(b.posts),
      ),
    );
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
    if (
      c?.op === "edit" ||
      c?.op === "measure" ||
      c?.op === "record" ||
      c?.op === "label" ||
      c?.op === "describe"
    )
      targets.push("Post:" + c.id);
    if (c?.op === "reply" || c?.op === "resolveReply")
      targets.push("Conversation:" + c.id);
    if (c?.op === "reconcile")
      targets.push("Post:" + c.id, "Post:" + c.receiptId);
    if (c?.op === "toggle" || c?.op === "language")
      targets.push("Account:" + c.id);
    if (
      (c?.op === "schedule" || c?.op === "pause" || c?.op === "cancel") &&
      Array.isArray(c.ids)
    )
      for (const id of c.ids) targets.push("Post:" + id);
    this.storage.assertFresh(b, body?.version, targets);
    try {
      const ids = new Set(
        c?.op === "move"
          ? [c.id]
          : c?.op === "addCycle"
            ? [c.baseline, c.test]
            : (c?.op === "schedule" || c?.op === "retryFailed") &&
                Array.isArray(c.ids)
              ? c.ids
              : [],
      );
      const next = changeBoard(
        b,
        body.change,
        await this.stale(b.posts.filter((p) => ids.has(p.id))),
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
      if (c.op === "label" || c.op === "describe") {
        const p = b.posts.find((p) => p.id === c.id)!;
        const media = await mediaOf(this.topics, p);
        if (!media || media.of !== c.of)
          throw new InvalidPlan("The media changed. Refresh first.");
        if (c.op === "describe" && media.kind !== "image")
          throw new InvalidPlan("Only an image takes a description.");
        if (
          c.op === "label" &&
          !c.on &&
          media.origin === "made" &&
          c.reason === undefined
        )
          throw new InvalidPlan("Say briefly why this needs no AI label.");
      }
      let draft: Topic | undefined =
        c.op === "acceptIdea" ? draftFor(next, c.id) : undefined;
      if (c.op === "plan" && c.video) {
        const p = next.posts[0];
        if ("topic" in c.video) {
          if (
            !(await this.topics.list()).some(
              (t) => t.id === p.production!.topic && t.format !== "Post",
            )
          )
            throw new InvalidPlan("Choose an active video topic.");
        } else {
          draft = {
            id: p.production!.topic,
            title: p.title,
            format: "Both",
            style: c.video.style,
          };
          if (
            (await this.topics.list()).some(
              (t) => t.title.toLowerCase() === p.title.toLowerCase(),
            )
          )
            throw new InvalidPlan("That topic exists. Link it instead.");
        }
      }
      if (c.op === "approveVideo") {
        const p = next.posts.find((p) => p.id === c.id)!;
        const expected = validateCut(c.cut);
        const { cut } = await produce(
          this.topics,
          p.production!.topic,
          expected,
        );
        if (
          cut.digest !== expected.digest ||
          cut.job !== expected.job ||
          cut.revision !== expected.revision
        )
          throw new InvalidPlan(
            "The preview changed. Review the current cut again.",
          );
      }
      if (draft && this.topics.titleValidationError?.(draft.title))
        throw new InvalidPlan("Check the topic title.");
      if (
        c.op === "plan" &&
        (
          await this.stale(
            next.posts.slice(0, next.posts.length - b.posts.length),
          )
        ).length
      )
        throw new InvalidPlan("Select a current approved revision.");
      if (
        c.op === "approveVideo" &&
        (await this.stale(next.posts.filter((p) => p.id === c.id))).length
      )
        throw new InvalidPlan("Video changed. Refresh first.");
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
        await this.view(
          this.storage.durable ? await this.storage.read() : next,
        ),
      );
    } catch (e) {
      if (e instanceof InvalidPlan) return JsonResponse.Error(422, e.message);
      throw e;
    }
  }
  private readonly versions = new PostVersions({
    model: () => this.ai.options().pairs[0],
    brands: () => this.topics.listBrands(),
    complete: (request) => createStudioCompletion(this.ai)(request),
  });
  private async versioned<T>(
    auth: string | undefined,
    call: (board: SocialBoard) => Promise<T>,
  ) {
    authorize(auth);
    if (!this.storage.durable) throw new ServiceUnavailableException();
    try {
      return JsonResponse.Ok(await call(await this.storage.read()));
    } catch (e) {
      if (e instanceof InvalidPlan) return JsonResponse.Error(422, e.message);
      // The kind only: a message could repeat copy or profile text.
      new Logger(SocialController.name).error(
        "Post versions failed: " +
          (e instanceof Error ? e.constructor.name : typeof e),
      );
      throw new ServiceUnavailableException();
    }
  }
  @Post("versions/preview")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  previewVersions(
    @Headers("authorization") auth: string | undefined,
    @Body() body: unknown,
  ) {
    return this.versioned(auth, (b) => this.versions.preview(b, body));
  }
  @Post("versions")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  sendVersions(
    @Headers("authorization") auth: string | undefined,
    @Body() body: unknown,
  ) {
    return this.versioned(auth, (b) => this.versions.send(b, body));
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
