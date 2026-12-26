import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { StudioPackage, StudioEligibility, StudioEligibleOutput } from "@veyra/contracts";
import type { TopicStore } from "./topic-store";
import { studioDigest, studioLatestCandidate, studioUuid, type StudioRun } from "./studio-store";
import { checkRights, exact, object, promotionDigest, required, reviewConflict, reviewedRender } from "./studio-review";

export const STUDIO_FILE_TYPES: Readonly<Record<string, string>> = {
  "post.txt": "text/plain; charset=utf-8", "short.txt": "text/plain; charset=utf-8", "video.mp4": "video/mp4",
  "captions.vtt": "text/vtt; charset=utf-8", "captions.srt": "application/x-subrip", "cover.png": "image/png",
};
function validate(value: unknown): StudioPackage {
  if (!object(value)) throw new BadRequestException();
  if (!["Post", "Video", "Both"].includes(value.selection as string)) throw new BadRequestException();
  const ids = [...(value.selection !== "Video" ? ["postRevisionId"] : []), ...(value.selection !== "Post" ? ["videoRevisionId", "jobId"] : [])];
  exact(value, ["selection", "expectedVersion", ...ids]);
  if (!Number.isSafeInteger(value.expectedVersion) || (value.expectedVersion as number) < 1 || ids.some(k => typeof value[k] !== "string" || !studioUuid(value[k] as string))) throw new BadRequestException();
  const normalized = structuredClone(value);
  for (const id of ids) normalized[id] = (normalized[id] as string).toLowerCase();
  return normalized as unknown as StudioPackage;
}
/** No filesystem lookup, URL fetch or temporary public archive is involved. */
export class StudioPackageService {
  constructor(private readonly store: TopicStore) {}
  async download(topicId: string, runId: string, body: unknown): Promise<Buffer> {
    const input = validate(body);
    return this.store.studioReviewTransaction(topicId, null, async store => {
      const run = await store.readRun(topicId, runId); if (!run) throw new NotFoundException();
      if (run.version !== input.expectedVersion) return reviewConflict();
      const scope = required(await store.readStudioScope(topicId)); if (scope.archived) return reviewConflict();
      const files = new Map<string, Buffer>(); let short: string | undefined;
      for (const kind of input.selection === "Both" ? ["Post", "Video"] as const : [input.selection]) {
        const p = run.promoted?.[kind];
        const id = kind === "Post" ? input.postRevisionId : input.videoRevisionId;
        if (!p || p.revisionId !== id || !p.approvedDigest || p.approvedDigest !== promotionDigest(p) || studioDigest(p.short) !== p.shortDigest) return reviewConflict();
        const candidate = studioLatestCandidate(run, kind);
        if (!candidate || studioDigest(candidate) !== p.candidateDigest) return reviewConflict();
        const head = required(await store.readRevisions(topicId, kind)).history[0];
        // The existing revision projection supplies the verification-loss latch.
        if (!head || head.revision.id !== id || head.needsReview || head.editorial?.status !== "Approved" || studioDigest(head.revision.text) !== p.textDigest) return reviewConflict();
        if (short !== undefined && short !== p.short) return reviewConflict();
        short = p.short;
        if (kind === "Post") files.set("post.txt", Buffer.from(head.revision.text));
        else {
          const render = reviewedRender(run);
          if (input.jobId !== p.jobId || input.jobId !== render.step.jobId || p.coverDigest !== studioDigest(render.cover.toString("base64"))) return reviewConflict();
          await checkRights(store, topicId, id!);
          // exportCut runs the existing firstCutBlocker/planCutReview check at
          // the byte read, under this same topic lock. Never trust cached UI flags.
          const video = await store.exportCut(topicId, id!, input.jobId!, "video");
          const captions = await store.exportCut(topicId, id!, input.jobId!, "captions");
          if (!Buffer.isBuffer(video) || !Buffer.isBuffer(captions) || !video.equals(render.video) || !captions.equals(render.captions)) return reviewConflict();
          files.set("video.mp4", video); files.set("captions.vtt", captions); files.set("captions.srt", render.srt); files.set("cover.png", render.cover);
        }
      }
      files.set("short.txt", Buffer.from(short!));
      files.set("README.txt", Buffer.from("Private reviewed export. Nothing has been published.\nVideo has burned-in captions; use the VTT or SRT for accessibility, not a second visible caption overlay.\n"));
      return zip(files);
    });
  }
  /**
   * One private file of a run. A rendered artifact is only served to the URL
   * its immutable render job was given: a superseded render's URL yields no
   * bytes rather than the bytes of a newer render.
   */
  async file(topicId: string, runId: string, name: string, render?: string | null): Promise<Buffer> {
    if (!Object.hasOwn(STUDIO_FILE_TYPES, name)) throw new NotFoundException();
    const run = await this.store.readRun(topicId, runId); if (!run) throw new NotFoundException();
    if (name === "post.txt") {
      const candidate = studioLatestCandidate(run, "Post");
      if (candidate?.output !== "Post") throw new NotFoundException();
      return Buffer.from(candidate.blocks.map(b => b.text).join("\n\n"));
    }
    if (name === "short.txt") {
      const candidate = studioLatestCandidate(run, run.topic.format === "Video" ? "Video" : "Post");
      if (!candidate || candidate.output === "Brief") throw new NotFoundException(); return Buffer.from(candidate.short);
    }
    const r = reviewedRender(run);
    if (typeof render !== "string" || render.toLowerCase() !== r.step.jobId.toLowerCase()) throw new NotFoundException();
    const bytes = ({ "video.mp4": r.video, "captions.vtt": r.captions, "captions.srt": r.srt, "cover.png": r.cover } as Record<string, Buffer>)[name];
    if (!bytes) throw new NotFoundException(); return Buffer.from(bytes);
  }
  async eligibility(run: StudioRun): Promise<StudioEligibility> {
    const check = async (selection: "Post" | "Video"): Promise<StudioEligibleOutput> => {
      const p = run.promoted?.[selection];
      if (!p) return { eligible: false, blockedBy: "approval" };
      const scope = await this.store.readStudioScope(run.topicId);
      if (scope?.archived) return { eligible: false, blockedBy: "archived" };
      const view = await this.store.readRevisions(run.topicId, selection);
      const head = view && !("conflict" in view) ? view.history[0] : null;
      if (!head || head.revision.id !== p.revisionId) return { eligible: false, blockedBy: "superseded" };
      if (head.needsReview) return { eligible: false, blockedBy: "evidence" };
      if (head.editorial?.status === "Changes requested") return { eligible: false, blockedBy: "changes-requested" };
      if (head.editorial?.status !== "Approved" || p.approvedDigest !== promotionDigest(p)) return { eligible: false, blockedBy: "approval" };
      const candidate = studioLatestCandidate(run, selection);
      if (!candidate || studioDigest(candidate) !== p.candidateDigest) return { eligible: false, blockedBy: "superseded" };
      if (selection === "Video") {
        const cut = p.jobId ? await this.store.readCutReview(run.topicId, p.revisionId, p.jobId) : null;
        if (!cut || "conflict" in cut) return { eligible: false, blockedBy: "artifacts" };
        if (!cut.canExport) return { eligible: false, blockedBy: cut.blockedBy ?? "approval" };
        try { await checkRights(this.store, run.topicId, p.revisionId); const r = reviewedRender(run); if (r.step.jobId !== p.jobId) return { eligible: false, blockedBy: "superseded" }; }
        catch (error) { if (error instanceof ConflictException) return { eligible: false, blockedBy: "inputs" }; throw error; }
      }
      return { eligible: true, blockedBy: null };
    };
    const post = await check("Post"), video = await check("Video");
    return { post, video, both: !post.eligible ? post : video };
  }
}
function crc32(bytes: Buffer): number {
  let n = 0xffffffff;
  for (const b of bytes) { n ^= b; for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0); }
  return (n ^ 0xffffffff) >>> 0;
}
/** Small fixed manifest, ZIP32 stored entries with CRCs and a central directory. */
function zip(files: Map<string, Buffer>): Buffer {
  const locals: Buffer[] = [], directory: Buffer[] = []; let offset = 0;
  for (const [name, bytes] of files) {
    const filename = Buffer.from(name); const crc = crc32(bytes);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(bytes.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(filename.length, 26);
    locals.push(local, filename, bytes);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(bytes.length, 20); central.writeUInt32LE(bytes.length, 24); central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(offset, 42);
    directory.push(central, filename); offset += local.length + filename.length + bytes.length;
  }
  const central = Buffer.concat(directory); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.size, 8); end.writeUInt16LE(files.size, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}
