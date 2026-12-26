import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { MediaAsset, NarrationVoice, OutputKind, PreviewBoard, PreviewNarrationTakeIds, PreviewVisualIds, StudioApproveAction, StudioCandidate, StudioSaveAction } from "@veyra/contracts";
import type { TopicStore } from "./topic-store";
import { studioActiveSteps, studioCanonical, studioDigest, studioLatestCandidate, studioUuid, type StudioPromotion, type StudioRun } from "./studio-store";
import { decodeNarrationBoard, NARRATION_BEATS, STORYBOARD_PREFIX } from "./narration-view";
import { decodePreviewArtifacts } from "./preview-artifacts";
import { decodeNarrationAudio } from "./narration-audio";

/** Trusted, detached production plan. Adapters publish it only inside the review transaction. */
export interface StudioProduction {
  jobId: string;
  board: PreviewBoard;
  visuals: PreviewVisualIds;
  takeIds: PreviewNarrationTakeIds;
  scenes: {
    beat: typeof NARRATION_BEATS[number]; assetId: string; clip: Buffer; takeId: string; audio: Buffer;
    /** Provenance of the reviewed visual: the approved source asset or the original illustration. */
    name: string; rights: string;
    line: string; voice: NarrationVoice; seed: number; speed: number;
  }[];
  video: Buffer;
  captions: Buffer;
}
export const reviewConflict = (): never => { throw new ConflictException(); };
export function required<T>(value: T): Exclude<T, null | { conflict: true }> {
  if (value === null || (typeof value === "object" && "conflict" in value)) return reviewConflict();
  return value as Exclude<T, null | { conflict: true }>;
}
export const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const uuid = (v: unknown): v is string => typeof v === "string" && studioUuid(v);
export function exact(v: Record<string, unknown>, keys: string[]) {
  if (Object.keys(v).sort().join() !== keys.sort().join()) throw new BadRequestException();
}
export function selectionKeys(selection: unknown): string[] {
  if (!["Post", "Video", "Both"].includes(selection as string)) throw new BadRequestException();
  return [...(selection !== "Video" ? ["postRevisionId"] : []), ...(selection !== "Post" ? ["videoRevisionId", "jobId"] : [])];
}
function validate(body: unknown): StudioSaveAction | StudioApproveAction {
  if (!object(body) || !uuid(body.requestId) || !Number.isSafeInteger(body.expectedVersion) || (body.expectedVersion as number) < 1) throw new BadRequestException();
  const base = ["kind", "requestId", "expectedVersion"];
  if (body.kind === "save") {
    exact(body, [...base, "snapshotId", "confirmedClaimIds", "outputs", "jobId"]);
    if (!uuid(body.snapshotId) || !Array.isArray(body.confirmedClaimIds) || body.confirmedClaimIds.length > 100 || body.confirmedClaimIds.some(id => !uuid(id)) || new Set(body.confirmedClaimIds).size !== body.confirmedClaimIds.length || !Array.isArray(body.outputs) || body.outputs.length < 1 || body.outputs.length > 2 || (body.jobId !== null && !uuid(body.jobId))) throw new BadRequestException();
    const kinds = new Set();
    for (const out of body.outputs) {
      if (!object(out)) throw new BadRequestException();
      exact(out, ["output", "candidateVersion", "expectedHeadId"]);
      if (!["Post", "Video"].includes(out.output as string) || kinds.has(out.output) || !Number.isSafeInteger(out.candidateVersion) || (out.candidateVersion as number) < 1 || (out.expectedHeadId !== null && !uuid(out.expectedHeadId))) throw new BadRequestException();
      kinds.add(out.output);
    }
    if (kinds.has("Video") !== (body.jobId !== null)) throw new BadRequestException();
  } else if (body.kind === "approve") {
    const keys = selectionKeys(body.selection); exact(body, [...base, "selection", ...keys]);
    if (keys.some(k => k === "jobId" ? body[k] !== null && !uuid(body[k]) : !uuid(body[k]))) throw new BadRequestException();
  } else throw new BadRequestException();
  const action = structuredClone(body) as unknown as StudioSaveAction | StudioApproveAction;
  action.requestId = action.requestId.toLowerCase();
  if (action.kind === "save") {
    action.snapshotId = action.snapshotId.toLowerCase();
    action.confirmedClaimIds = action.confirmedClaimIds.map(id => id.toLowerCase());
    for (const out of action.outputs) out.expectedHeadId = out.expectedHeadId?.toLowerCase() ?? null;
    action.jobId = action.jobId?.toLowerCase() ?? null;
  } else {
    if (action.postRevisionId !== undefined) action.postRevisionId = action.postRevisionId.toLowerCase();
    if (action.videoRevisionId !== undefined) action.videoRevisionId = action.videoRevisionId.toLowerCase();
    if (action.jobId !== undefined) action.jobId = action.jobId?.toLowerCase() ?? null;
  }
  return action;
}
export function reviewedRender(run: StudioRun) {
  const step = studioActiveSteps(run).findLast(s => s.stage === "render" && s.state === "done");
  if (!step || !object(step.inputs) || !object(step.inputs.payload) || !object(step.result)) return reviewConflict();
  const text = STORYBOARD_PREFIX + JSON.stringify(step.inputs.payload.board);
  if (!decodeNarrationBoard(text)) return reviewConflict();
  const result = step.result;
  if (["mp4", "vtt", "srt", "cover"].some(k => typeof result[k] !== "string")) return reviewConflict();
  const pair = decodePreviewArtifacts(result.mp4 as string, result.vtt as string);
  if (pair.kind !== "ok") return reviewConflict();
  return { step, text, board: step.inputs.payload.board as unknown as PreviewBoard,
    video: Buffer.from(result.mp4 as string, "base64"), captions: Buffer.from(result.vtt as string, "base64"),
    srt: Buffer.from(result.srt as string, "base64"), cover: Buffer.from(result.cover as string, "base64") };
}
export const promotionDigest = (p: StudioPromotion) => studioDigest({ revisionId: p.revisionId, candidateDigest: p.candidateDigest, textDigest: p.textDigest, shortDigest: p.shortDigest, jobId: p.jobId, coverDigest: p.coverDigest });

export class StudioReview {
  constructor(private readonly store: TopicStore) {}
  async action(topicId: string, runId: string, body: unknown): Promise<StudioRun> {
    const action = validate(body); const payload = studioCanonical(action);
    return this.store.studioReviewTransaction(topicId, action.requestId, async store => {
      const run = await store.readRun(topicId, runId); if (!run) throw new NotFoundException();
      const replay = await store.readStudioAction(topicId, runId, action.requestId, payload);
      if (replay) return required(replay);
      const scope = await store.readStudioScope(topicId);
      if (run.version !== action.expectedVersion || !scope || scope.archived || run.status === "stopped") return reviewConflict();
      // The run's frozen inputs must still be the current ones. Approving one
      // output never renews the consent of an independent output's work.
      if (scope.digest !== run.scopeDigest) return reviewConflict();
      if (action.kind === "save") await this.save(store, run, action);
      else await this.approve(store, run, action);
      const current = required(await store.readStudioScope(topicId));
      // Advance only the heads this promotion created; every other head and the
      // frozen evidence scope stay as they were, so stale generation fences hold.
      for (const kind of ["Post", "Video"] as const) {
        const promoted = run.promoted?.[kind];
        if (promoted && current.heads[kind] === promoted.revisionId) run.heads[kind] = promoted.revisionId;
      }
      run.version++;
      return required(await store.commitStudioReview(run, action.requestId, payload));
    });
  }
  private async save(store: TopicStore, run: StudioRun, action: StudioSaveAction) {
    const scope = required(await store.readStudioScope(run.topicId));
    // Human verification may have changed since generation. Revalidate every cited
    // claim against the selected current snapshot instead of auto-verifying it.
    const brief = required(await store.readBrief(run.topicId));
    const snapshot = brief.history[0];
    if (!snapshot || snapshot.snapshot.id !== action.snapshotId || snapshot.needsReview) return reviewConflict();
    if (studioCanonical(scope.heads) !== studioCanonical(run.heads)) return reviewConflict();
    const candidates: StudioCandidate[] = [];
    const draftBrief = studioLatestCandidate(run, "Brief"); if (!draftBrief) return reviewConflict();
    candidates.push(draftBrief);
    for (const out of action.outputs) {
      const candidate = studioLatestCandidate(run, out.output);
      if (!candidate || candidate.version !== out.candidateVersion || out.expectedHeadId !== scope.heads[out.output]) return reviewConflict();
      candidates.push(candidate);
    }
    const selected = new Set(action.confirmedClaimIds);
    const verified = new Set(brief.verified.map(c => c.claimId));
    const frozen = new Set(snapshot.snapshot.evidence.map(c => c.claimId));
    if (action.confirmedClaimIds.some(id => !verified.has(id) || !frozen.has(id))) return reviewConflict();
    for (const candidate of candidates) for (const ref of candidate.citations) {
      // Catalog citations and older writing receipts can have no claimId. Only
      // an explicitly selected, already verified snapshot claim with the same
      // recorded citation and exact quote may bridge that reference. Never
      // create a claim, infer verification or mutate the immutable candidate.
      const matching = snapshot.snapshot.evidence.filter(e => selected.has(e.claimId) && verified.has(e.claimId) &&
        (ref.claimId === null || ref.claimId === e.claimId) && e.value === ref.citation && e.text.includes(ref.quote));
      if (matching.length !== 1) return reviewConflict();
    }
    for (const out of action.outputs) {
      const candidate = candidates.find(c => c.output === out.output)!;
      if (candidate.output === "Brief") return reviewConflict();
      const render = out.output === "Video" ? reviewedRender(run) : null;
      if (render && render.step.jobId !== action.jobId) return reviewConflict();
      const text = candidate.output === "Post" ? candidate.blocks.map(b => b.text).join("\n\n") : render!.text;
      if (!text || [...text].length > 4000) return reviewConflict();
      const view = required(await store.saveRevision(run.topicId, out.output, { snapshotId: action.snapshotId, expectedHeadId: out.expectedHeadId, text }));
      const revisionId = view.history[0]!.revision.id;
      if (render) {
        await store.attachStudioProduction(run.topicId, revisionId, production(run, render, await store.listMedia(run.topicId) ?? []));
        required(await store.importMedia(run.topicId, { name: "Studio reviewed cover.png", mime: "image/png", rights: "Original programmatic cover", approved: true, base64: render.cover.toString("base64") }));
      }
      run.promoted ??= {};
      run.promoted[out.output] = { revisionId, candidateDigest: studioDigest(candidate), textDigest: studioDigest(text), short: candidate.short, shortDigest: studioDigest(candidate.short), jobId: render?.step.jobId ?? null, coverDigest: render ? studioDigest(render.cover.toString("base64")) : null };
    }
    // Saving never touches either editorial state machine.
  }
  private async approve(store: TopicStore, run: StudioRun, action: StudioApproveAction) {
    const outputs: OutputKind[] = action.selection === "Both" ? ["Post", "Video"] : [action.selection];
    for (const kind of outputs) {
      const p = run.promoted?.[kind];
      const id = kind === "Post" ? action.postRevisionId : action.videoRevisionId;
      if (!p || p.revisionId !== id || studioDigest(p.short) !== p.shortDigest) return reviewConflict();
      // Only a live candidate may receive an official editorial decision: a
      // shared-fact revision invalidates candidates without clearing promotions.
      const candidate = studioLatestCandidate(run, kind);
      if (!candidate || candidate.output === "Brief" || studioDigest(candidate) !== p.candidateDigest || candidate.short !== p.short) return reviewConflict();
      const view = required(await store.readRevisions(run.topicId, kind)); const head = view.history[0];
      if (!head || head.revision.id !== id || head.needsReview || studioDigest(head.revision.text) !== p.textDigest || head.editorial?.status === "Changes requested") return reviewConflict();
      if (kind === "Video") {
        // The bound render must still be the reviewed one, whichever job the action names.
        if (p.jobId !== null) {
          const render = reviewedRender(run);
          if (render.step.jobId !== p.jobId || studioDigest(render.cover.toString("base64")) !== p.coverDigest) return reviewConflict();
        }
        if (action.jobId !== null) {
          if (action.jobId !== p.jobId) return reviewConflict();
          await checkRights(store, run.topicId, p.revisionId);
        }
      }
      const status = head.editorial?.status ?? "Draft";
      if (status === "Draft") required(await store.recordDecision(run.topicId, kind, { revisionId: id!, status: "In review" }));
      if (status !== "Approved") required(await store.recordDecision(run.topicId, kind, { revisionId: id!, status: "Approved" }));
      if (kind === "Video" && action.jobId !== null) {
        const cut = required(await store.readCutReview(run.topicId, id!, action.jobId!));
        // Naming a ready job is not consent to approve its cut. Only the
        // separate cut-review action may record that decision; studio approval
        // can bind an already explicitly approved, currently eligible cut.
        if (!cut.canExport) return reviewConflict();
        p.cutApproved = true;
      }
      p.approvedDigest = promotionDigest(p);
    }
  }
}
/**
 * The approved library asset behind one reviewed visual, rechecked at promotion:
 * recorded rights and imported provenance only. A generated motion clip belongs
 * to the revision and beat that made it, so it never becomes approved footage;
 * an original illustration (null) names no asset. Undefined means refused.
 */
export function studioFootageSource(library: MediaAsset[], supplied: unknown): MediaAsset | null | undefined {
  if (supplied === null) return null;
  const inputId = object(supplied) && typeof supplied.inputId === "string" ? supplied.inputId.toLowerCase() : null;
  const source = inputId === null ? undefined : library.find(asset => asset.id.toLowerCase() === inputId);
  if (!source || !source.rights.trim() || source.generated !== undefined) return undefined;
  return source;
}
function production(run: StudioRun, render: ReturnType<typeof reviewedRender>, library: MediaAsset[]): StudioProduction {
  const steps = studioActiveSteps(run);
  const scenes = NARRATION_BEATS.map((beat, i) => {
    const voice = steps.findLast(s => s.stage === "narration" && s.scene === beat && s.state === "done");
    const visual = steps.findLast(s => s.stage === "visuals" && s.scene === beat && s.state === "done");
    if (!voice || !visual || !object(voice.result) || !object(visual.result) || typeof voice.result.audio !== "string" || typeof visual.result.clip !== "string" || !object(voice.inputs) || !object(voice.inputs.payload) || !object(visual.inputs) || !object(visual.inputs.payload)) return reviewConflict();
    // Approved library footage keeps its recorded rights and name through
    // promotion; an original illustration is recorded as a programmatic cover.
    const source = studioFootageSource(library, visual.inputs.payload.asset);
    if (source === undefined) return reviewConflict();
    const audio = decodeNarrationAudio(voice.result.audio); if (!audio) return reviewConflict();
    return { beat, assetId: randomUUID(), clip: Buffer.from(visual.result.clip, "base64"), takeId: randomUUID(), audio,
      name: source ? `${source.name} · ${beat}` : `${beat} illustration.mp4`,
      rights: source ? `Approved library footage: ${source.rights}` : "Original programmatic illustration",
      line: render.board.scenes[i]!.line, voice: voice.inputs.payload.voice as NarrationVoice,
      seed: voice.inputs.payload.seed as number, speed: (voice.inputs.payload.speed as number | undefined) ?? 100 };
  });
  return { jobId: render.step.jobId, board: render.board, scenes, visuals: scenes.map(s => s.assetId) as PreviewVisualIds,
    takeIds: scenes.map(s => s.takeId) as PreviewNarrationTakeIds, video: render.video, captions: render.captions };
}
export async function checkRights(store: TopicStore, topicId: string, revisionId: string) {
  const media = required(await store.readMedia(topicId, revisionId));
  for (const beat of NARRATION_BEATS) {
    const id = media.slots[beat]; const asset = media.assets.find(a => a.id === id);
    if (!asset || !asset.rights.trim()) return reviewConflict();
  }
}
