import { usedWords } from "../brands/avoided-words";
import type { StudioCandidate, StudioExampleCheck, StudioWordCheck } from "@veyra/contracts";
import { missingWords, nearMiss, repeatedStretches, stem, terms } from "./studio-terms";
import { studioLatestCandidate, type StudioRun } from "./studio-store";

/** Everything the AI was given to work from, as one form per word. */
function sourceWords(run: StudioRun): Map<string, string> {
  const words = [run.topic.title, ...(run.preparation?.excerpts ?? []).flatMap(item => [item.title, item.text])].flatMap(terms);
  return new Map(words.map(word => [stem(word), word]));
}

/**
 * What the creator reads before anything is made from an example. The word hint
 * compares spelling only: a listed word may still be right, and an unlisted one
 * wrong, so it never decides.
 */
export function studioExampleCheck(brief: Extract<StudioCandidate, { output: "Brief" }>, run: StudioRun): StudioExampleCheck {
  const { example, evidence, comparedOn } = brief.brief;
  const cited = evidence.find(block => block.text === example);
  const ids = new Set(cited?.kind === "factual" ? cited.citations : []);
  return { candidateId: brief.id, text: example, answer: brief.brief.answer, wantedAnswer: run.wantedAnswer ?? null, corrections: run.corrections ?? [], wanted: run.wantedExample ?? null, subject: brief.brief.subject ?? null, comparedOn: comparedOn ?? null,
    sources: brief.citations.filter(item => ids.has(item.id)).map(({ title, citation, quote }) => ({ title, citation, quote })),
    unfamiliar: missingWords(`${example} ${comparedOn ?? ""}`, sourceWords(run)) };
}

/**
 * The same hint for everything the finished post, script and drawings say. A
 * missing word one letter away from a source word is listed as a likely typo.
 */
export function studioWordCheck(post: StudioCandidate | null, video: StudioCandidate | null, run: StudioRun): StudioWordCheck | null {
  const texts = [
    ...(post?.output === "Post" ? [...post.blocks.map(block => block.text), post.short] : []),
    ...(video?.output === "Video" ? [...video.storyboard.scenes.flatMap(scene => [scene.line, scene.caption]),
      ...(video.shape === 2 ? video.sceneGraphics ?? [] : []).flatMap(item => item === null ? [] : [item.title, item.subtitle, ...item.items.flatMap(entry => [entry.name, entry.text])])] : []),
  ];
  if (texts.length === 0) return null;
  const known = sourceWords(run);
  const typos: StudioWordCheck["typos"] = []; const unfamiliar: string[] = [];
  for (const word of missingWords(texts.join(" \n "), known)) {
    const meant = nearMiss(word, known.values());
    if (meant === null) unfamiliar.push(word); else typos.push({ word, meant });
  }
  const brief = studioLatestCandidate(run, "Brief");
  const avoid = run.preparation?.brand?.avoidWords;
  return { typos, unfamiliar, ...(avoid ? { avoided: usedWords(avoid, texts) } : {}), ...(brief?.output === "Brief" ? { answer: brief.brief.answer } : {}), repeats: post?.output === "Post" ? repeatedStretches(post.blocks.map(block => block.text)) : [] };
}
