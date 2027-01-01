import { COMMON, PLAIN, repeatedStretches, stem, terms } from "./studio-terms";

/** One paragraph or scene, with the quotes it rests on. */
export interface StylePassage {
  text: string;
  quotes: readonly string[];
}

const parts = new Intl.Segmenter("en", { granularity: "sentence" });
/** The segmenter ends a sentence after these. */
const SHORTENED = /(?:^|[\s(])(?:e\.g|i\.e|approx|vs|etc|Dr|Mr|Mrs|Ms|No|St)\.$/u;
export const sentences = (text: string): string[] => text.split(/\n+/).flatMap(line => {
  const found: string[] = [];
  for (const { segment } of parts.segment(line)) {
    if (found.length && SHORTENED.test(found.at(-1)!.trimEnd())) found.push(found.pop()! + segment);
    else found.push(segment);
  }
  return found.map(sentence => sentence.trim());
}).filter(Boolean);
const wordsOf = (text: string) => text.match(/[\p{L}\p{N}]+(?:['’.,-][\p{L}\p{N}]+)*/gu) ?? [];

// English only. Other languages get no such hint rather than a wrong one.
const THINGS = "(?:files?|computers?|devices?|accounts?|passwords?|programs?|apps?|photos?)";
/** Words that widen a fact. A source has to use one of the same kind before a draft may. */
const WIDE = [
  new RegExp(`\\b(?:always|never|nothing|everything|everyone|everybody|nobody|no one|impossible|guarantee[ds]?|completely|entirely|perfect(?:ly)?|every (?:single )?time|(?:on|with|for|in) any ${THINGS}|no ${THINGS} (?:is|are|has|have|gets?|will|can)|all (?:of )?(?:your |the |my |our )?${THINGS})\\b`, "iu"),
  /\b(?:often|usually|mostly|most(?= (?:of(?! it\b)|people|files|computers|problems|cases|accounts|users|apps))|rarely|commonly|typically|generally|normally|almost always|hardly ever|in most cases)\b/iu,
];
/** These narrow a fact instead: "not always", or a fix that "costs nothing". */
const NARROW = /(?:(?:\bnot|n['’]t|\bhardly|\bnearly)\s+(?:ever\s+be\s+)?(?:always|all|any|every|everything|everyone|usually|often|completely|entirely|perfect(?:ly)?|guaranteed|impossible)|\bcosts?\s+nothing|\bnothing\s+(?:left|else))\b/giu;
/** Words on a button or in somebody's mouth are not the draft's own claim. */
const QUOTED = /“[^”\n]*”|"[^"\n]*"/gu;
const claims = (kind: RegExp, sentence: string) => kind.test(sentence.replace(QUOTED, " ").replace(NARROW, " "));
const telling = (text: string) => new Set(terms(text).map(stem).filter(root => !COMMON.has(root) && !PLAIN.has(root)));

/**
 * Sentences that say more than the quotes behind them, such as "nothing breaks".
 * `settled` is what the creator wrote or approved. A sentence about the same
 * thing may be as strong as that.
 */
export function widerThanSources(passages: readonly StylePassage[], settled: readonly string[]): string[] {
  const agreed = settled.flatMap(sentences).map(sentence => ({ sentence, own: telling(sentence) }));
  return passages.flatMap(({ text, quotes }) => sentences(text).filter(sentence => {
    if (/\?["'”’)]*$/u.test(sentence) || agreed.some(item => item.sentence === sentence)) return false;
    const own = telling(sentence);
    return WIDE.some(kind => claims(kind, sentence) && !quotes.some(quote => claims(kind, quote)) &&
      !agreed.some(item => claims(kind, item.sentence) && [...own].some(root => item.own.has(root))));
  }));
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
