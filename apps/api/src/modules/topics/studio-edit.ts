import { randomUUID } from "node:crypto";
import type { PreviewBoard, StudioBlock, StudioCandidate, StudioEditAction, StudioSceneGraphic } from "@veyra/contracts";
import { reworded } from "../ai/studio-graphics";
import { decodeNarrationBoard, STORYBOARD_PREFIX } from "./narration-view";

type Post = Extract<StudioCandidate, { output: "Post" }>;
/** Only a script with typed short copy can keep both in step. */
type Script = Extract<StudioCandidate, { output: "Video"; shape: 2 }>;
/** The place and new words of a correction. */
export type StudioEdit = Pick<Extract<StudioEditAction, { part: "paragraph" | "scene" }>, "part" | "index" | "text"> | Pick<Extract<StudioEditAction, { part: "drawing" }>, "part" | "index" | "words">;
/** A scene without a drawing shows a plain title card, so its correction starts from one. */
const CARD: StudioSceneGraphic = { layout: "card", title: "", subtitle: "", items: [], highlight: null };
/** The candidates the creator is reading, and the next free version number. */
export interface StudioEditable { post: StudioCandidate | null; video: StudioCandidate | null; version: number }

const LIMIT = 4000;
const length = (text: string) => Array.from(text).length;
const swap = <T>(items: readonly T[], at: number, next: T): T[] => items.map((item, i) => i === at ? next : item);
/** Joined, the blocks must still be exactly the spoken lines. */
const joins = (blocks: readonly StudioBlock[], short: string) => blocks.map(item => item.text).join(" ") === short;

/** The short copy's blocks after one line changed. Their sources stay wherever the split still allows it. */
function shortBlocks(blocks: readonly StudioBlock[], lines: readonly string[], index: number, text: string, short: string): StudioBlock[] {
  const line = lines[index]!;
  const aligned = blocks.length === lines.length && blocks.every((item, i) => item.text === lines[i]);
  const at = aligned ? index : blocks.findIndex(item => item.text.includes(line));
  if (at >= 0) {
    const next = swap(blocks, at, { ...blocks[at]!, text: blocks[at]!.text.replace(line, () => text) });
    if (joins(next, short)) return next;
  }
  // The line runs across blocks, so no block's sources can be trusted to cover the new words.
  return [{ kind: "plain", text: short }];
}

/**
 * New versions carrying the creator's words, or null when there is nothing to
 * correct there. Stored candidates are never changed. The short copy is the
 * five spoken lines, so a corrected scene also makes a new version of the Post
 * that shares it.
 */
export function studioEdited({ post, video, version }: StudioEditable, edit: StudioEdit): StudioCandidate[] | null {
  const { index } = edit;
  if (edit.part === "paragraph") {
    const { text } = edit;
    if (post?.output !== "Post") return null;
    const old = post.blocks[index];
    if (!old || old.text === text) return null;
    const blocks = swap(post.blocks, index, { ...old, text });
    if (length(blocks.map(item => item.text).join("\n\n")) > LIMIT) return null;
    return [{ ...post, id: randomUUID(), version, blocks }];
  }
  if (video?.output !== "Video" || video.shape !== 2) return null;
  const script: Script = video;
  if (edit.part === "drawing") {
    // Documentary scenes are always footage, which shows no words of its own.
    if (index >= script.storyboard.scenes.length || script.storyboard.style === "Documentary") return null;
    const drawings = script.storyboard.scenes.map((_, i) => script.sceneGraphics?.[i] ?? null);
    const old = drawings[index] ?? CARD, next = reworded(old, edit.words);
    if (next === null || JSON.stringify(next) === JSON.stringify(reworded(old, old))) return null;
    return [{ ...script, id: randomUUID(), version, sceneGraphics: swap(drawings, index, next) }];
  }
  const { text } = edit;
  const lines = script.storyboard.scenes.map(scene => scene.line);
  if (lines[index] === undefined || lines[index] === text) return null;
  const board = decodeNarrationBoard(STORYBOARD_PREFIX + JSON.stringify({ ...script.storyboard,
    scenes: swap(script.storyboard.scenes, index, { ...script.storyboard.scenes[index]!, line: text }) }));
  if (!board) return null;
  const short = swap(lines, index, text).join(" ");
  const follow = (blocks: readonly StudioBlock[]) => shortBlocks(blocks, lines, index, text, short);
  const shared: Post | null = post?.output === "Post" ? post.shape === 2 ? { ...post, id: randomUUID(), version, short, shortBlocks: follow(post.shortBlocks) } :
    { ...post, id: randomUUID(), version, short } : null;
  return [...(shared ? [shared] : []), { ...script, id: randomUUID(), version: shared ? version + 1 : version,
    storyboard: board as PreviewBoard, short, shortBlocks: follow(script.shortBlocks) }];
}
