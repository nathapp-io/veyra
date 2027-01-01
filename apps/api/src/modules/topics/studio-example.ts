import { usedWords } from "../brands/avoided-words";
import type { StudioCandidate, StudioExampleCheck, StudioWordCheck } from "@veyra/contracts";
import { missingWords, nearMiss, repeatedStretches, stem, tellsExample, terms } from "./studio-terms";
import { copiedFromSources, longSentences, sentenceLimit, sentences, widerThanSources, type StylePassage } from "./studio-style";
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

/** More than this share of long sentences is a habit, not an exception. */
const LONG_SHARE = 1 / 3;
/** A run is read every few seconds, and a finished candidate never changes. */
const styles = new Map<string, Pick<StudioWordCheck, "untold" | "wider" | "copied" | "long">>();
function studioStyle(post: StudioCandidate | null, video: StudioCandidate | null, run: StudioRun) {
  const key = JSON.stringify([run.runId, post && [post.id, post.version], video && [video.id, video.version], studioLatestCandidate(run, "Brief")?.id, run.corrections, run.wantedAnswer]);
  const known = run.runId === undefined ? undefined : styles.get(key);
  if (known) return known;
  const style = readStyle(post, video, run);
  if (styles.size >= 50) styles.delete(styles.keys().next().value!);
  styles.set(key, style);
  return style;
}
/** How the finished copy reads, next to the quotes each part names. Hints only. */
function readStyle(post: StudioCandidate | null, video: StudioCandidate | null, run: StudioRun): Pick<StudioWordCheck, "untold" | "wider" | "copied" | "long"> {
  const quoted = (candidate: StudioCandidate, ids: readonly string[]) => (candidate.citations ?? []).filter(({ id }) => ids.includes(id)).map(({ quote }) => quote);
  const own: StylePassage[] = post?.output === "Post" ? post.blocks.map(block => ({ text: block.text, quotes: quoted(post, block.kind === "factual" ? block.citations : []) })) : [];
  const short: StylePassage[] = post?.output === "Post" && post.shape === 2 ? post.shortBlocks.map(block => ({ text: block.text, quotes: quoted(post, block.kind === "factual" ? block.citations : []) })) : [];
  const spoken: StylePassage[] = video?.output === "Video" && video.shape === 2 ? video.storyboard.scenes.map((scene, i) => ({ text: scene.line, quotes: quoted(video, video.sceneCitations?.[i] ?? []) })) : [];
  const brief = studioLatestCandidate(run, "Brief"), settled = [...(brief?.output === "Brief" ? [brief.brief.answer, brief.brief.example] : []), ...(run.corrections ?? []), ...(run.wantedAnswer ? [run.wantedAnswer] : [])];
  const wider = [...new Set(widerThanSources([...own, ...short, ...spoken], settled))], copied = copiedFromSources(own);
  const texts = own.map(({ text }) => text), limit = sentenceLimit(run.preparation?.brand?.examples), of = texts.flatMap(sentences).length, { length: count } = longSentences(texts, limit);
  const told = brief?.output !== "Brief" ? undefined : brief.brief;
  const passages = own.length > 0 ? own.map(({ text }) => text) : spoken.length > 0 ? [spoken.map(({ text }) => text).join(" ")] : null;
  const untold = passages !== null && told?.subject !== undefined && told.comparedOn === undefined && !tellsExample(passages, told.subject, run.topic.title) ? told.subject : undefined;
  return { ...(untold ? { untold } : {}), ...(wider.length ? { wider } : {}), ...(copied.length ? { copied } : {}), ...(count > 1 && count > of * LONG_SHARE ? { long: { count, of, limit } } : {}) };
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
  return { typos, unfamiliar, ...studioStyle(post, video, run), ...(avoid ? { avoided: usedWords(avoid, texts) } : {}), ...(brief?.output === "Brief" ? { answer: brief.brief.answer } : {}), repeats: post?.output === "Post" ? repeatedStretches(post.blocks.map(block => block.text)) : [] };
}
