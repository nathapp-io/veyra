import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { StudioChange, StudioChangePreview, StudioEditAction, StudioExampleAction, StudioResumeAction, StudioReviseAction, StudioStageKey, StudioStopAction } from "@veyra/contracts";
import { drawingWords } from "../ai/studio-graphics";
import { NARRATION_BEATS } from "./narration-view";
import type { StudioPrepareService } from "./studio-prepare";
import { studioCanonical, studioRunStyle, studioUuid, type StudioInvalidation, type StudioRun, type StudioStore } from "./studio-store";

export interface StudioChangePlan {
  preview: StudioChangePreview;
  invalidate: StudioInvalidation[];
  pace?: { scene: string; speed: number };
  /** Run-local style change; the topic record keeps its own saved style. */
  style?: "Simple" | "Color" | "Documentary";
}
const media: StudioStageKey[] = ["narration", "visuals", "alignment", "render"];
export const allStudioStages: StudioStageKey[] = ["evidence", "brief", "post", "storyboard", ...media];
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

export function studioChange(value: unknown): StudioChange {
  if (!record(value) || Object.keys(value).sort().join(",") !== "targets,text" ||
      typeof value.text !== "string" || !value.text.trim() || value.text.length > 2000 || !value.text.isWellFormed() || value.text.includes("\0") ||
      !Array.isArray(value.targets) || value.targets.length < 1 || value.targets.length > 7 || new Set(value.targets).size !== value.targets.length ||
      value.targets.some(t => !["brief", "post", "short", "storyboard", "narration", "visuals", "cover"].includes(t))) throw new BadRequestException();
  return { text: value.text, targets: [...value.targets] as StudioChange["targets"] };
}

/** Deterministic, fail-closed scope recognition; never ask a model to authorize its own scope. */
export function planStudioChange(change: StudioChange, run: StudioRun): StudioChangePlan | null {
  const text = change.text.trim().replace(/[.!]$/, "");
  const pace = /^(slow down|speed up) scene (one|two|three|four|five|[1-5])$/i.exec(text);
  const tempo = /^set scene (one|two|three|four|five|[1-5]) (?:pace|speed) to (\d{2,3})%$/i.exec(text);
  if ((pace || tempo) && change.targets.length === 1 && change.targets[0] === "narration" && run.topic.format !== "Post") {
    const number = (pace ? pace[2]! : tempo![1]!).toLowerCase();
    const index = /^[1-5]$/.test(number) ? Number(number) - 1 : ["one", "two", "three", "four", "five"].indexOf(number);
    const scene = NARRATION_BEATS[index]!;
    const current = run.sceneSpeeds?.[scene] ?? run.preparation?.preferences.speed ?? 100;
    const speed = tempo ? Number(tempo[2]) : current + (pace![1]!.toLowerCase() === "slow down" ? -5 : 5);
    if (speed < 75 || speed > 125) return null;
    return { preview: { change, affected: [{ output: "Video", stages: ["narration", "alignment", "render"],
      reason: `Scene ${index + 1} (${scene}) only: take at ${speed}%, dependent timing, render and package. Other takes and the Post stay unchanged.` }] },
      invalidate: [{ stage: "narration", scene }, { stage: "alignment", scene }, { stage: "render" }], pace: { scene, speed } };
  }
  // Shared factual instructions necessarily affect every dependent output. Human evidence
  // verification remains separate; writing still validates these instructions against excerpts.
  if (change.targets.length === 1 && change.targets[0] === "brief" && /^change (?:the )?shared (?:claim|fact) to .+/i.test(text)) {
    const affected: StudioChangePreview["affected"] = [{ output: "Brief", stages: ["evidence", "brief"], reason: "Shared evidence and brief change; dependent outputs and package must be reviewed again." }];
    if (run.topic.format !== "Video") affected.push({ output: "Post", stages: ["post"], reason: "Depends on the shared claim, including short copy." });
    if (run.topic.format !== "Post") affected.push({ output: "Video", stages: ["storyboard", ...media], reason: "Depends on the shared claim, timing, render and package." });
    return { preview: { change, affected }, invalidate: allStudioStages.map(stage => ({ stage })) };
  }
  // A style change restyles this run's storyboard, scenes and cover. The creator
  // only reaches it when the chosen style has no qualifying approved footage.
  const restyle = /^change (?:the )?style to (Simple|Color|Documentary)$/i.exec(text);
  if (restyle && change.targets.length === 1 && change.targets[0] === "visuals" && run.topic.format !== "Post") {
    const wanted = restyle[1]!.toLowerCase();
    const style = (["Simple", "Color", "Documentary"] as const).find(item => item.toLowerCase() === wanted);
    if (!style || style === studioRunStyle(run)) return null;
    return { preview: { change, affected: [{ output: "Video", stages: ["storyboard", "narration", "visuals", "alignment", "render"],
      reason: `Style ${style}: the five scenes, their narration, visuals, cover and package are regenerated. Any saved Post stays unchanged.` }] },
      invalidate: [{ stage: "storyboard" }, { stage: "narration" }, { stage: "visuals" }, { stage: "alignment" }, { stage: "render" }],
      style };
  }
  // Anything not unambiguously mapped above requires clarification, not a broad rerun.
  return null;
}

type RecoveryAction = StudioStopAction | StudioResumeAction | StudioReviseAction | StudioExampleAction | StudioEditAction;
export class StudioChanges {
  constructor(private readonly store: StudioStore, private readonly prepare: StudioPrepareService) {}

  async action(topicId: string, runId: string, body: unknown): Promise<StudioRun> {
    const action = validateAction(body);
    const run = await this.store.readRun(topicId, runId);
    if (!run) throw new NotFoundException();
    // Replay durable receipts before consuming an ephemeral preview or checking a later version.
    const replay = await this.store.readStudioAction(topicId, runId, action.requestId, studioCanonical(action));
    if (replay) { if ("conflict" in replay) throw new ConflictException(); return replay; }
    if (run.version !== action.expectedVersion) throw new ConflictException();
    const consent = (action.kind === "resume" || action.kind === "revise") && action.token !== undefined ? await this.prepare.consumeConsent({
      token: action.token, requestId: action.requestId, consent: true,
    }, { topicId, runId, expectedVersion: action.expectedVersion, kind: action.kind,
      ...(action.kind === "revise" ? { change: action.change } : {}) }) : undefined;
    const result = await this.store.applyStudioAction({ topicId, runId, action, payload: studioCanonical(action),
      ...(consent ? { renewal: { start: consent.start, preparation: consent.preparation,
        invalidate: consent.recovery!.invalidate, ...(consent.recovery!.pace ? { pace: consent.recovery!.pace } : {}) } } : {}) });
    if (!result) throw new NotFoundException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }
}

/** One line without control characters, kept exactly as typed. */
const shortLine = (value: unknown, limit: number): boolean => typeof value === "string" && value.isWellFormed() && value.trim() === value &&
  value.length > 0 && Array.from(value).length <= limit && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
function validateAction(value: unknown): RecoveryAction {
  if (!record(value) || typeof value.requestId !== "string" || !studioUuid(value.requestId) ||
      !Number.isSafeInteger(value.expectedVersion) || (value.expectedVersion as number) < 1 || !["stop", "resume", "revise", "example", "edit"].includes(value.kind as string)) throw new BadRequestException();
  const keys = ["kind", "requestId", "expectedVersion", ...(value.kind === "revise" ? ["token", "change"] : value.kind === "example" ? ["decision", "candidateId", ...(value.decision === "wish" ? ["wish"] : value.decision === "answer" ? ["answer", "fix"].filter(key => Object.hasOwn(value, key)) : [])] : value.kind === "edit" ? ["candidateId", "part", "index", value.part === "drawing" ? "words" : "text"] : value.kind === "resume" && value.token !== undefined ? ["token"] : [])];
  if (Object.keys(value).length !== keys.length || !keys.every(k => Object.hasOwn(value, k)) ||
      (Object.hasOwn(value, "token") && (typeof value.token !== "string" || !studioUuid(value.token)))) throw new BadRequestException();
  if (value.kind === "revise") studioChange(value.change);
  if (value.kind === "example" && (!["use", "another", "wish", "answer"].includes(value.decision as string) || (value.decision === "wish" && !shortLine(value.wish, 80)) || (value.decision === "answer" && (![value.answer, value.fix].some(item => item !== undefined) || ![value.answer, value.fix].every(item => item === undefined || shortLine(item, 200)))) || typeof value.candidateId !== "string" || !studioUuid(value.candidateId))) throw new BadRequestException();
  if (value.kind === "edit" && (!["paragraph", "scene", "drawing"].includes(value.part as string) || !Number.isInteger(value.index) || (value.index as number) < 0 ||
      !(value.part === "drawing" ? drawingWords(value.words) : shortLine(value.part === "paragraph" && typeof value.text === "string" ? value.text.replaceAll("\n", " ") : value.text, value.part === "paragraph" ? 4000 : 2000)) || typeof value.candidateId !== "string" || !studioUuid(value.candidateId))) throw new BadRequestException();
  return { ...value, requestId: value.requestId.toLowerCase() } as unknown as RecoveryAction;
}
