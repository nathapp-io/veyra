import {
  Body,
  Controller,
  ConflictException,
  Headers,
  Header,
  HttpCode,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { SocialBoard, Account } from "@veyra/contracts";
import { readGrant } from "./grants";
import { PlannerStorage, authorize } from "./social.controller";
import { changeBoard } from "./board";

type Action = {
  account: string;
  version: number;
  confirmed: boolean;
  op: "sync" | "send";
  id?: string;
  reply?: string;
};
type Row = Record<string, unknown>;
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid social request or provider response");
}
function row(data: unknown): Row {
  check(data && typeof data === "object" && !Array.isArray(data));
  return data as Row;
}
function list(value: unknown) {
  const data = row(value).data;
  check(Array.isArray(data) && data.length <= 20);
  return data.map(row);
}
function identifier(value: unknown) {
  check(typeof value === "string" && /^\d{1,40}(?:_\d{1,40})?$/.test(value));
  return value;
}
function count(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    return value;
}
function summary(edge: unknown) {
  if (edge && row(edge).summary)
    return count(row(row(edge).summary).total_count);
}
function clean(value: unknown, max: number) {
  return typeof value === "string"
    ? value.replaceAll("\0", "").trim().slice(0, max)
    : "";
}
function canonical(value: unknown, fb: boolean) {
  check(typeof value === "string");
  const url = new URL(value);
  const host = fb ? "facebook.com" : "instagram.com";
  check(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      [host, "www." + host].includes(url.hostname),
  );
  url.hostname = host;
  url.hash = "";
  const keys = [...url.searchParams.keys()];
  for (const k of keys)
    if (!["story_fbid", "id", "v"].includes(k)) url.searchParams.delete(k);
  url.searchParams.sort();
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.href;
}
function merge(board: SocialBoard, a: Account, posts: Row[]) {
  const fb = a.network === "facebook";
  const now = new Date();
  let added = 0,
    received = 0;
  for (const item of posts) {
    const remoteId = identifier(item.id);
    const url = canonical(fb ? item.permalink_url : item.permalink, fb);
    let post = board.posts.find(
      (p) =>
        p.account === a.id &&
        p.state === "recorded" &&
        (p.remoteId === remoteId ||
          p.dispatch?.remote === remoteId ||
          p.url === url),
    );
    if (!post) {
      const text =
        clean(fb ? item.message : item.caption, 10000) ||
        "Media without caption";
      const stamp = fb ? item.created_time : item.timestamp;
      check(typeof stamp === "string");
      const at = new Date(stamp).toISOString();
      board = changeBoard(
        board,
        {
          op: "import",
          account: a.id,
          url,
          title: text.slice(0, 100),
          text,
          at,
        },
        [],
        now,
      );
      post = board.posts[0];
      check(post);
      post.history = [{ at: now.toISOString(), action: "Provider import" }];
      added++;
    }
    check(!post.remoteId || post.remoteId === remoteId);
    post.remoteId = remoteId;
    post.latest = {
      at: now.toISOString(),
      likes: fb ? summary(item.likes) : count(item.like_count),
      comments: fb ? summary(item.comments) : count(item.comments_count),
    };
    if (!item.comments) continue;
    for (const comment of list(item.comments)) {
      const id = identifier(comment.id);
      const text = clean(fb ? comment.message : comment.text, 4000);
      if (!text) continue;
      const existing = board.inbox.find(
        (t) => t.account === a.id && t.remoteId === id,
      );
      if (existing) {
        check(existing.postId === post.id);
        existing.text = text;
        continue;
      }
      board.inbox.unshift({
        id: randomUUID(),
        account: a.id,
        remoteId: id,
        postId: post.id,
        kind: "comment",
        text,
        closed: false,
        reply: "",
      });
      received++;
    }
  }
  return {
    board,
    message:
      "Checked " +
      posts.length +
      " posts. Added " +
      added +
      " posts and " +
      received +
      " comments.",
  };
}

export async function runSync(
  storage: Pick<PlannerStorage, "read" | "save" | "durable"> &
    Partial<Pick<PlannerStorage, "assertFresh">>,
  input: Action,
  grantFor = readGrant,
  request = fetch,
) {
  check(
    storage.durable &&
      process.env.VEYRA_SOCIAL_SYNC === "1" &&
      input?.confirmed === true,
  );
  const board = await storage.read();
  const a = board.accounts.find((account) => account.id === input.account);
  check(a && !a.paused);
  if (storage.assertFresh)
    storage.assertFresh(board, input.version, [
      "Account:" + a.id,
      ...(input.op === "send" ? ["Conversation:" + input.id] : []),
    ]);
  else check(board.version === input.version);
  const fb = a.network === "facebook";
  check(fb || a.network === "instagram");
  const grant = await grantFor(a);
  check(grant && grant.expiresAt > Date.now());
  const base =
    (fb ? "https://graph.facebook.com/" : "https://graph.instagram.com/") +
    "v27.0/";
  async function graph(path: string, body?: URLSearchParams) {
    const response = await request(base + path, {
      headers: { Authorization: "Bearer " + grant!.token },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      method: body ? "POST" : "GET",
      body,
    });
    check(response.ok);
    const result = row(await response.json());
    check(!result.error);
    return result;
  }
  if (input.op === "sync") {
    // A provider may already expose a publication whose receipt is still in flight.
    // A claim started after this read will conflict with the snapshot save below.
    check(
      !board.posts.some(
        (p) => p.account === a.id && p.dispatch?.state === "sending",
      ),
    );
    const fields = fb
      ? "id,message,created_time,permalink_url,likes.limit(0).summary(true),comments.limit(20).summary(true){id,message}"
      : "id,caption,timestamp,permalink,like_count,comments_count,comments.limit(20){id,text}";
    const result = await graph(
      identifier(grant.nativeId) +
        (fb ? "/posts?" : "/media?") +
        new URLSearchParams({ limit: "20", fields }),
    );
    const next = merge(board, a, list(result));
    next.board.version = board.version + 1;
    await storage.save(next.board);
    return { message: next.message };
  }
  check(process.env.VEYRA_SOCIAL_LIVE === "yes");
  const thread = board.inbox.find(
    (t) => t.account === a.id && t.id === input.id,
  );
  check(
    input.op === "send" &&
      thread &&
      thread.kind === "comment" &&
      !thread.closed &&
      !thread.delivery &&
      thread.reply.trim() &&
      thread.reply === input.reply,
  );
  check(
    board.posts.some(
      (p) => p.account === a.id && p.id === thread.postId && p.remoteId,
    ),
  );
  const path = identifier(thread.remoteId) + (fb ? "/comments" : "/replies");
  // Check the exact saved thread and grant before reserving a write. A stale
  // credential or changed thread has no external effect and must remain editable.
  const attempt = randomUUID();
  const stopped = {
    message: "Reply not sent. Review the conversation and account.",
  };
  const preflight = async () => {
    const current = await grantFor(a);
    const fresh = await storage.read();
    const owner = fresh.accounts.find((v) => v.id === a.id);
    const target = fresh.inbox.find((t) => t.id === thread.id);
    const changed =
      !current ||
      current.nativeId !== grant.nativeId ||
      current.token !== grant.token ||
      current.generation !== grant.generation ||
      current.expiresAt <= Date.now() ||
      !owner ||
      owner.paused ||
      owner.pauseGeneration !== a.pauseGeneration ||
      !target ||
      target.account !== a.id ||
      target.closed ||
      target.postId !== thread.postId ||
      target.remoteId !== thread.remoteId ||
      target.text !== thread.text ||
      target.reply !== input.reply;
    return { fresh, target, changed };
  };
  let claimed = false;
  for (let i = 0; i < 5; i++) {
    const { fresh, target, changed } = await preflight();
    if (changed || !target || target.delivery) return stopped;
    target.delivery = {
      state: "unknown",
      attempt,
      text: target.reply,
      at: new Date().toISOString(),
    };
    fresh.version++;
    try {
      await storage.save(fresh);
      claimed = true;
      break;
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
    }
  }
  if (!claimed) return stopped;
  // Committing the claim can wait behind another transaction. Recheck the
  // grant, pause generation and comment after that wait, before any POST.
  const { fresh, target, changed } = await preflight();
  if (!target || target.delivery?.attempt !== attempt) return stopped;
  if (changed) {
    delete target.delivery;
    fresh.version++;
    await storage.save(fresh);
    return stopped;
  }
  // No retries of the provider POST. Only retry saving the same receipt.
  try {
    const result = await graph(
      path,
      new URLSearchParams({ message: thread.reply }),
    );
    const receipt = identifier(result.id);
    for (let i = 0; i < 5; i++) {
      const latest = await storage.read();
      const target = latest.inbox.find((t) => t.id === thread.id);
      check(target?.delivery?.attempt === attempt);
      target.delivery = { ...target.delivery, state: "confirmed", receipt };
      target.closed = true;
      latest.version++;
      try {
        await storage.save(latest);
        return { message: "Reply confirmed." };
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
      }
    }
  } catch {
    // After submission an exception cannot establish whether the reply landed.
  }
  return {
    message:
      "Reply unconfirmed. Check the conversation on the platform before taking any further action.",
  };
}

@Controller("social")
export class SyncController {
  private storage = new PlannerStorage(process.env.VEYRA_DATABASE_URL);
  async onModuleDestroy() {
    await this.storage.close();
  }
  @Post("sync")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async change(
    @Headers("authorization") auth: string | undefined,
    @Body() input: Action,
  ) {
    if (!process.env.VEYRA_SOCIAL_OWNER_KEY) throw new UnauthorizedException();
    authorize(auth);
    if (!this.storage.durable) throw new ServiceUnavailableException();
    try {
      return { ret: 0, data: await runSync(this.storage, input) };
    } catch {
      return {
        ret: -422,
        message:
          "Check sync settings, account permissions and saved changes. Reload or use manual entry.",
      };
    }
  }
}
