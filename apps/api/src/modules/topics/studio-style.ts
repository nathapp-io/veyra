import { repeatedStretches } from "./studio-terms";

/** One paragraph or scene, with the quotes it rests on. */
export interface StylePassage {
  text: string;
  quotes: readonly string[];
}

const parts = new Intl.Segmenter("en", { granularity: "sentence" });
export const sentences = (text: string): string[] =>
  text.split(/\n+/).flatMap(line => [...parts.segment(line)].map(({ segment }) => segment.trim())).filter(Boolean);
const wordsOf = (text: string) => text.match(/[\p{L}\p{N}]+(?:['’.,-][\p{L}\p{N}]+)*/gu) ?? [];

/** Words that widen a fact. A source has to use one of the same kind before a draft may. */
const WIDE = [
  /\b(?:always|never|nothing|everything|everyone|everybody|nobody|no one|impossible|guarantee[ds]?|completely|entirely|perfect(?:ly)?|every time|any (?:file|computer|device|account|password)|all (?:files|computers|devices|accounts|passwords))\b/iu,
  /\b(?:often|usually|mostly|most(?= (?:of(?! it\b)|people|files|computers|problems|cases|accounts|users|apps))|rarely|commonly|typically|generally|normally|almost always|hardly ever|in most cases)\b/iu,
];
/** These narrow a fact instead: "not always", or a fix that "costs nothing". */
const NARROW = /(?:(?:\bnot|n['’]t|\bhardly|\bnearly)\s+(?:always|every|everything|everyone|usually|often|completely|entirely|perfect)|\bcosts?\s+nothing|\bnothing\s+(?:new|more|left|else))\b/giu;

/**
 * Sentences that say more than the quotes behind them, such as "nothing breaks".
 * `settled` is what the creator already approved, which is never held against the draft.
 */
export function widerThanSources(passages: readonly StylePassage[], settled: string): string[] {
  return passages.flatMap(({ text, quotes }) => sentences(text).filter(sentence =>
    !sentence.endsWith("?") && !settled.includes(sentence) && WIDE.some(kind => kind.test(sentence.replace(NARROW, " ")) && !quotes.some(quote => kind.test(quote)) && !kind.test(settled))));
}

/** How long a sentence may be before it reads long: a little over the longest in the brand's own examples. */
export function sentenceLimit(examples: readonly string[] | undefined): number {
  const longest = Math.max(0, ...(examples ?? []).flatMap(sentences).map(sentence => wordsOf(sentence).length));
  return longest ? Math.min(25, Math.max(12, longest + 4)) : 25;
}
export const longSentences = (texts: readonly string[], limit: number): string[] =>
  texts.flatMap(sentences).filter(sentence => wordsOf(sentence).length > limit);

/** The longest run of at least eight words that a passage takes over from one of its quotes. */
export const copiedFromSources = (passages: readonly StylePassage[]): string[] =>
  [...new Set(passages.flatMap(({ text, quotes }) => quotes.flatMap(quote => repeatedStretches([quote, text], 8))))];
