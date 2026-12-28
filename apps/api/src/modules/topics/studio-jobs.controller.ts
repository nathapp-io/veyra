import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Headers, HttpCode, PayloadTooLargeException, Post, UseFilters } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import type { StudioJobFinish, StudioJobLease, StudioWorkerHeartbeat } from "@veyra/contracts";
import { StudioRunner } from "./studio-runner";
import { studioUuid } from "./studio-store";
import { decodePreviewArtifacts } from "./preview-artifacts";
import { decodeNarrationAudio } from "./narration-audio";
import { TopicStorageUnavailableFilter } from "./topic-storage-unavailable.filter";

@Controller("studio-jobs")
@UseFilters(TopicStorageUnavailableFilter)
export class StudioJobsController {
  constructor(private readonly runner: StudioRunner) {}
  @Post("heartbeat")
  @HttpCode(200)
  heartbeat(@Headers("origin") origin: string | undefined, @Body() body: unknown) {
    refuseOrigin(origin); exact(body, ["version", "workerId", "capabilities"]);
    if (body.version !== 1 || typeof body.workerId !== "string" || body.workerId.length < 1 || body.workerId.length > 200 ||
      !record(body.capabilities) || Object.entries(body.capabilities).some(([key, value]) => !["voice", "aligner", "graphics", "ffmpeg"].includes(key) || value !== true)) throw new BadRequestException();
    this.runner.heartbeat(body as unknown as StudioWorkerHeartbeat);
    return JsonResponse.Ok({ accepted: true });
  }
  @Post("claim")
  @HttpCode(200)
  async claim(@Headers("origin") origin: string | undefined, @Body() body: unknown) {
    refuseOrigin(origin); exact(body, []);
    return JsonResponse.Ok(await this.runner.claimJob());
  }
  @Post("renew")
  @HttpCode(200)
  async renew(@Headers("origin") origin: string | undefined, @Body() body: unknown) {
    refuseOrigin(origin); exact(body, leaseKeys); validateLease(body);
    if (!await this.runner.renewJob(body as unknown as StudioJobLease)) throw new ConflictException();
    return JsonResponse.Ok({ renewed: true });
  }
  @Post("finish")
  @HttpCode(200)
  async finish(@Headers("origin") origin: string | undefined, @Body() body: unknown) {
    refuseOrigin(origin);
    const request = studioFinishRequest(body);
    if (!await this.runner.finishJob(request)) throw new ConflictException();
    return JsonResponse.Ok({ accepted: true });
  }
}
function refuseOrigin(origin: string | undefined) { if (origin !== undefined) throw new ForbiddenException(); }
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function exact(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  if (!record(value) || Object.keys(value).length !== keys.length || !keys.every(k => Object.hasOwn(value, k))) throw new BadRequestException();
}
const leaseKeys = ["version", "jobId", "leaseId", "step", "inputDigest"];
function validateLease(value: Record<string, unknown>) {
  if (value.version !== 1 || typeof value.jobId !== "string" || !studioUuid(value.jobId) ||
    typeof value.leaseId !== "string" || !studioUuid(value.leaseId) ||
    typeof value.step !== "string" || !["narration", "visuals", "alignment", "render"].includes(value.step) ||
    typeof value.inputDigest !== "string" || !/^[a-f0-9]{64}$/.test(value.inputDigest)) throw new BadRequestException();
}
function bytes(value: unknown, max: number): Buffer {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new BadRequestException();
  if (value.length > 4 * Math.ceil(max / 3)) throw new PayloadTooLargeException();
  const result = Buffer.from(value, "base64");
  if (result.length > max) throw new PayloadTooLargeException();
  if (result.toString("base64") !== value) throw new BadRequestException();
  return result;
}

/** Runtime wire validation happens before durable job lookup or any worker-result dispatch. */
export function studioFinishRequest(body: unknown): StudioJobFinish {
  if (!record(body)) throw new BadRequestException();
  const misheard = body.error === "speech" && body.step === "alignment" && Object.hasOwn(body, "misheard");
  exact(body, [...leaseKeys, Object.hasOwn(body, "error") ? "error" : "result", ...(misheard ? ["misheard"] : [])]); validateLease(body);
  // A line has at most 2,000 characters, so no word of it is further along.
  if (misheard && (!Number.isInteger(body.misheard) || (body.misheard as number) < 0 || (body.misheard as number) >= 2000)) throw new BadRequestException();
  if (Object.hasOwn(body, "error")) {
    if (typeof body.error !== "string" || !["media", "needs-media", "rights", "duration", "limit", "tooling", "worker", "alignment", "speech"].includes(body.error)) throw new BadRequestException();
    return body as unknown as StudioJobFinish;
  }
  const result = body.result;
  if (body.step === "render") {
    exact(result, ["mp4", "vtt", "srt", "cover"]);
    bytes(result.mp4, 64 * 1024 * 1024); bytes(result.vtt, 64 * 1024);
    const pair = decodePreviewArtifacts(result.mp4, result.vtt);
    if (pair.kind !== "ok") throw new BadRequestException();
    const srt = bytes(result.srt, 64 * 1024);
    try { if (!/\d\d:\d\d:\d\d,\d{3} --> \d\d:\d\d:\d\d,\d{3}/.test(new TextDecoder("utf-8", { fatal: true }).decode(srt))) throw new Error(); }
    catch { throw new BadRequestException(); }
    const cover = bytes(result.cover, 10 * 1024 * 1024);
    if (cover.length < 45 || !cover.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      cover.toString("ascii", 12, 16) !== "IHDR" || cover.readUInt32BE(16) !== 1080 || cover.readUInt32BE(20) !== 1920 ||
      cover.toString("ascii", cover.length - 8, cover.length - 4) !== "IEND") throw new BadRequestException();
  } else if (body.step === "narration") {
    exact(result, ["audio"]); bytes(result.audio, 4 * 1024 * 1024);
    if (!decodeNarrationAudio(result.audio)) throw new BadRequestException();
  } else if (body.step === "visuals") {
    exact(result, ["clip"]); bytes(result.clip, 10 * 1024 * 1024);
    if (decodePreviewArtifacts(result.clip, Buffer.from("WEBVTT\n\n00:00.000 --> 00:01.000\nIllustration\n").toString("base64")).kind !== "ok") throw new BadRequestException();
  } else {
    exact(result, ["cues", "seconds"]);
    if (!Number.isInteger(result.seconds) || (result.seconds as number) < 1 || (result.seconds as number) > 90 || !Array.isArray(result.cues) || result.cues.length < 1 || result.cues.length > 12) throw new BadRequestException();
    let end = 0;
    for (const cue of result.cues) {
      exact(cue, ["start", "end", "text"]);
      if (typeof cue.start !== "number" || !Number.isFinite(cue.start) || typeof cue.end !== "number" || !Number.isFinite(cue.end) ||
        cue.start < end || cue.end <= cue.start || cue.end > (result.seconds as number) ||
        typeof cue.text !== "string" || !cue.text.trim() || cue.text.length > 2000 || !cue.text.isWellFormed() ||
        [cue.start, cue.end].some(n => Math.abs(n * 30 - Math.round(n * 30)) > 0.00001)) throw new BadRequestException();
      end = cue.end;
    }
  }
  return body as unknown as StudioJobFinish;
}
