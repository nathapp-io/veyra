import { JsonResponse } from "@nathapp/nestjs-common";
import { sendGate, type SendGate } from "./ready";
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Post,
  ServiceUnavailableException,
  ConflictException,
  BadRequestException,
} from "@nestjs/common";
import { matchesVideo } from "./video";
import { createHash, randomUUID } from "node:crypto";
import type { SocialBoard, Delivery, Account } from "@veyra/contracts";
import { TOPIC_STORE, type TopicStore } from "../topics/topic-store";
import { PlannerStorage, authorize } from "./social.controller";
import { WorkerWatch, inspectQueue, missedWindow } from "./monitor";
import { readGrant, grantHealth, renewGrants } from "./grants";
import { reserveStep } from "./vault";
import {
  deliver,
  xConflict,
  xCostMilliUsd,
  type ProviderTransport,
} from "./providers";

const transport: ProviderTransport = async ({ url, ...options }) => {
  const response = await fetch(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  const retry = response.headers.get("retry-after");
  return {
    status: response.status,
    body: await response.json().catch(() => null),
    retryAfterSeconds: retry
      ? Number(retry) || Math.ceil((Date.parse(retry) - Date.now()) / 1000)
      : undefined,
  };
};
function event(p: Delivery, action: string) {
  p.history.push({ at: new Date().toISOString(), action });
}
function hold(p: Delivery, reason: string) {
  delete p.dispatch;
  p.state = "paused";
  event(p, reason);
}
async function eligible(topics: TopicStore, p: Delivery) {
  if (!p.source) return false;
  const { topic, kind, revision } = p.source;
  if (p.source.captionRevision) {
    const post = await topics.readRevisions(topic, "Post");
    const head = post && "history" in post ? post.history[0] : undefined;
    if (
      !head ||
      head.needsReview ||
      head.editorial?.status !== "Approved" ||
      head.revision.id !== p.source.captionRevision
    )
      return false;
  }
  const view = await topics.readRevisions(topic, kind);
  const h = view && "history" in view ? view.history[0] : undefined;
  if (
    !h ||
    h.revision.id !== revision ||
    h.editorial?.status !== "Approved" ||
    h.needsReview
  )
    return false;
  if (!(await topics.list()).some((t) => t.id === topic)) return false;
  if (kind === "Post") return !p.dispatch?.media;
  if (p.production) {
    const expected = p.production.cut;
    if (
      !expected ||
      expected.revision !== revision ||
      p.production.topic !== topic ||
      !p.dispatch?.media
    )
      return false;
    try {
      return (
        p.dispatch.media ===
          process.env.VEYRA_REEL_ORIGIN + "/" + expected.digest + ".mp4" &&
        (await matchesVideo(topics, topic, expected))
      );
    } catch {
      return false;
    }
  }
  const job = (await topics.readPreview(topic, revision))?.lastReady;
  if (!job || !p.dispatch?.media) return false;
  const cut = await topics.exportCut(topic, revision, job.id, "video");
  if (!Buffer.isBuffer(cut)) return false;
  const digest = createHash("sha256").update(cut).digest("hex");
  return (
    p.dispatch.media === process.env.VEYRA_REEL_ORIGIN + "/" + digest + ".mp4"
  );
}
type Repository = Pick<PlannerStorage, "read" | "save">;
type Grant = (
  a: Account,
) => Promise<
  | { nativeId: string; token: string; expiresAt: number; generation: string }
  | undefined
>;
const WINDOW_MS = 15 * 60_000;
const later = (sec: number) => new Date(Date.now() + sec * 1000).toISOString();

// Save a non-replayable claim before making any request. A lost receipt stays
// uncertain until the operator reconciles it in the network's own history.
export async function dispatchDue(
  store: Repository,
  grant: Grant,
  check: (p: Delivery) => Promise<boolean>,
  send: ProviderTransport,
  budget: number,
  reserve: (id: string, step: number) => boolean,
  gate: (p: Delivery, a: Account) => Promise<SendGate> = async () => ({
    problem: null,
    label: false,
  }),
) {
  const b = await store.read();
  const p = b.posts.find(
    (p) =>
      p.dispatch &&
      ["queued", "sending"].includes(p.dispatch.state) &&
      p.dispatch.next <= later(0),
  );
  const d = p?.dispatch;
  if (!p || !d) return;
  if (d.state === "sending") {
    d.state = "uncertain";
    event(p, "Expired delivery claim. Verify before recording a link.");
    await store.save({ ...b, version: b.version + 1 });
    return;
  }
  // Previously queued approvals derive the same deadline from their original slot.
  const deadline = Math.min(
    Date.parse(p.at) + WINDOW_MS,
    d.deadline ? Date.parse(d.deadline) : Infinity,
  );
  const expired = (at = Date.now()) =>
    !Number.isFinite(deadline) || at > deadline;
  const activeAccount = (account?: Account) =>
    account &&
    !account.paused &&
    (account.pauseGeneration ?? 0) === (d.pauseGeneration ?? 0);
  const a = b.accounts.find((a) => a.id === p.account);
  const g = a && activeAccount(a) ? await grant(a) : undefined;
  const others = b.posts
    .filter(
      (q) =>
        q.id !== p.id &&
        ["recorded", "scheduled"].includes(q.state) &&
        b.accounts.some((v) => v.network === "x" && v.id === q.account),
    )
    .map((q) => q.text);
  const month = later(0).slice(0, 7);
  const remaining =
    budget -
    (b.charges ?? [])
      .filter((c) => c.month === month)
      .reduce((n, c) => n + c.amount, 0);
  const cost = a?.network === "x" ? xCostMilliUsd(p.text) : 0;
  let ready: SendGate | undefined;
  if (
    !a ||
    !g ||
    g.generation !== d.generation ||
    g.nativeId !== d.identity ||
    g.expiresAt <= Date.now() ||
    p.state !== "scheduled" ||
    !(await check(p))
  ) {
    hold(p, "Check account, grant and source approval.");
  } else if ((ready = await gate(p, a)).problem !== null) {
    hold(p, "Not ready to post: " + ready.problem);
  } else if (d.label !== undefined && d.label !== ready.label) {
    hold(p, "The AI label changed since the approval. Review it again.");
  } else if (d.tries >= 20 || expired()) {
    hold(p, missedWindow);
  } else if (
    cost &&
    (!Number.isSafeInteger(remaining) ||
      remaining < cost ||
      xConflict(p.text, others))
  ) {
    hold(p, "Review X budget or duplicate text.");
  } else {
    if (cost) (b.charges ??= []).push({ month, amount: cost });
    d.state = "sending";
    d.attempt = randomUUID();
    d.next = later(120);
    d.tries++;
    event(p, "Claimed for delivery");
    await store.save({ ...b, version: b.version + 1 });
    const approved = await check(p);
    const current = await grant(a);
    const valid =
      current?.generation === g.generation &&
      current?.nativeId === g.nativeId &&
      current.expiresAt > Date.now() &&
      approved;
    const guarded: ProviderTransport = async (request) => {
      if (request.method === "POST") {
        // Complete slow export/approval checks before reading the final pause fence.
        const fresh = (await check(p)) ? await grant(a) : undefined;
        const latest = await store.read();
        const row = latest.posts.find((q) => q.id === p.id);
        const active = latest.accounts.find((q) => q.id === a.id);
        if (
          !activeAccount(active) ||
          expired() ||
          row?.dispatch?.attempt !== d.attempt ||
          row.dispatch.state !== "sending" ||
          row.state !== "scheduled" ||
          !fresh ||
          fresh.generation !== g.generation ||
          fresh.nativeId !== g.nativeId ||
          fresh.expiresAt <= Date.now()
        ) {
          return { status: 403, body: null };
        }
        return send({
          ...request,
          headers: {
            ...request.headers,
            Authorization: "Bearer " + fresh.token,
          },
        });
      }
      return send(request);
    };
    const result = !valid
      ? { status: "failed" as const, reason: "Connection or approval changed." }
      : !reserve(d.approval, d.tries)
        ? { status: "uncertain" as const, reason: "Previously attempted." }
        : await deliver(
            {
              platform: a.network,
              nativeId: g.nativeId,
              token: current.token,
              text: p.text,
              mediaUrl: d.media,
              uploadId: d.upload,
              aiLabel: ready.label,
              x: { remainingMilliUsd: remaining, otherTexts: others },
            },
            guarded,
          );
    for (let i = 0; i < 5; i++) {
      const fresh = await store.read();
      const row = fresh.posts.find((q) => q.id === p.id);
      const job = row?.dispatch;
      if (!row || job?.attempt !== d.attempt || job.state !== "sending") return;
      if (result.status === "published") {
        job.state = "published";
        delete job.media;
        row.state = "recorded";
        row.url = result.url;
        row.remoteId = result.nativeId;
        row.at = later(0);
        event(row, "Publication confirmed");
      } else if (result.status === "uncertain") {
        job.state = "uncertain";
        event(row, "Outcome unknown. Verify on the network.");
      } else if (
        !activeAccount(fresh.accounts.find((v) => v.id === p.account))
      ) {
        hold(row, "Account paused. Review schedule.");
      } else if (result.status === "processing") {
        job.upload = result.uploadId;
        job.next = later(30);
        job.state = "queued";
        event(row, "Reel processing");
      } else if (result.status === "retry" && job.tries < 4) {
        job.state = "queued";
        job.next = later(
          Math.max(30 * 2 ** job.tries, result.retryAfterSeconds ?? 0),
        );
        event(row, "Transient provider error. Waiting before retry.");
      } else {
        hold(row, result.status === "manual" ? "Post manually" : result.reason);
        if (valid && (result.status === "failed" || result.status === "retry"))
          row.retryable = true;
      }
      if (job.state === "queued" && expired(Date.parse(job.next))) {
        hold(
          row,
          "Retry exceeds approved publication window. Review schedule.",
        );
        if (result.status === "retry") row.retryable = true;
      }
      try {
        await store.save({ ...fresh, version: fresh.version + 1 });
        return;
      } catch (e) {
        if (!(e instanceof ConflictException)) throw e;
      }
    }
    return;
  }
  await store.save({ ...b, version: b.version + 1 });
}
function enabled(flag = process.env.VEYRA_SOCIAL_LIVE === "yes") {
  return (
    flag &&
    !!process.env.VEYRA_DATABASE_URL &&
    /^[!-~]{32,256}$/.test(process.env.VEYRA_SOCIAL_OWNER_KEY ?? "")
  );
}
@Controller("social")
export class DispatchController {
  private store = new PlannerStorage(process.env.VEYRA_DATABASE_URL);
  private readonly dispatch = new WorkerWatch(10_000);
  private readonly refresh = new WorkerWatch(60_000);
  private readonly timers: NodeJS.Timeout[] = [];
  constructor(@Inject(TOPIC_STORE) private topics: TopicStore) {}
  private recurring(watch: WorkerWatch, task: () => Promise<void>) {
    const run = () => void watch.tick(task);
    this.timers.push(setInterval(run, watch.interval).unref());
    run();
  }
  onModuleInit() {
    if (enabled())
      this.recurring(this.dispatch, () =>
        dispatchDue(
          this.store,
          readGrant,
          (p) => eligible(this.topics, p),
          transport,
          Number(process.env.VEYRA_X_MONTHLY_MILLIUSD ?? 0),
          reserveStep,
          (p, a) => sendGate(this.topics, p, a.network),
        ),
      );
    if (enabled(process.env.VEYRA_SOCIAL_RENEW === "1")) {
      this.recurring(this.refresh, async () =>
        renewGrants(
          (await this.store.read()).accounts.filter(
            (a) => !a.paused && a.network !== "tiktok",
          ),
        ),
      );
    }
  }
  @Get("health")
  @Header("Cache-Control", "no-store")
  async health(@Headers("authorization") auth?: string) {
    authorize(auth);
    if (!this.store.durable) throw new ServiceUnavailableException();
    const board = await this.store.read();
    const live = enabled(),
      renewal = enabled(process.env.VEYRA_SOCIAL_RENEW === "1");
    return {
      ret: 0,
      data: {
        version: board.version,
        live,
        renewal,
        dispatch: this.dispatch.snapshot(live),
        refresh: this.refresh.snapshot(renewal),
        ...inspectQueue(board, live, grantHealth),
      },
    };
  }
  async onModuleDestroy() {
    for (const timer of this.timers) clearInterval(timer);
    await this.store.close();
  }
  @Post("dispatch")
  @HttpCode(200)
  async queue(
    @Headers("authorization") auth: string | undefined,
    @Body()
    body: {
      id: string;
      identity: string;
      confirmed: boolean;
      version: number;
      media?: string;
    },
  ) {
    authorize(auth);
    if (!enabled()) throw new ServiceUnavailableException();
    const b: SocialBoard = await this.store.read();
    this.store.assertFresh(b, body?.version, ["Post:" + body?.id]);
    const p = b.posts.find((p) => p.id === body.id);
    const a = b.accounts.find((a) => a.id === p?.account);
    if (
      body.confirmed !== true ||
      !p ||
      !a ||
      a.paused ||
      p.attachment ||
      a.network === "tiktok" ||
      p.state !== "scheduled" ||
      p.dispatch ||
      Date.parse(p.at) <= Date.now() ||
      !p.source
    )
      throw new BadRequestException();
    const g = await readGrant(a);
    if (
      !g ||
      g.nativeId !== body.identity ||
      (g.expiresAt <= Date.parse(p.at) &&
        !(g.renewable && enabled(process.env.VEYRA_SOCIAL_RENEW === "1")))
    )
      throw new BadRequestException();
    const media = body.media;
    if (a.network === "instagram") {
      const u =
        typeof media === "string" && media.length < 2048
          ? URL.parse(media)
          : null;
      if (
        !u ||
        u.protocol !== "https:" ||
        u.username ||
        u.password ||
        u.search ||
        u.hash ||
        u.origin !== process.env.VEYRA_REEL_ORIGIN
      )
        throw new BadRequestException();
    } else if (media !== undefined || p.source?.kind === "Video")
      throw new BadRequestException();
    p.dispatch = {
      approval: randomUUID(),
      pauseGeneration: a.pauseGeneration ?? 0,
      deadline: new Date(Date.parse(p.at) + WINDOW_MS).toISOString(),
      generation: g.generation,
      identity: g.nativeId,
      state: "queued",
      media,
      next: p.at,
      tries: 0,
      attempt: "",
    };
    if (!(await eligible(this.topics, p))) throw new BadRequestException();
    const { problem, label } = await sendGate(this.topics, p, a.network);
    if (problem !== null)
      return JsonResponse.Error(422, "Not ready to post: " + problem);
    p.dispatch.label = label;
    if (p.auto && !p.auto.read) p.auto.read = new Date().toISOString();
    event(
      p,
      "Owner approved live delivery to " +
        a.network +
        " " +
        g.nativeId +
        " at " +
        p.at,
    );
    await this.store.save({ ...b, version: b.version + 1 });
    return { ret: 0, data: { ok: true } };
  }
}
