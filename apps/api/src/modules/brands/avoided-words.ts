import { UNSPACED } from "../topics/studio-terms";

// A letter that belongs to a spaced word. Chinese beside a Latin word does not join it.
const LETTER = `(?:(?!${UNSPACED.source})[\\p{L}\\p{M}\\p{N}])`;
// A hyphen needs no escape outside a class, and the u flag refuses one.
const escape = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
/** One form for case, width, accents typed two ways and curly apostrophes. */
const plain = (text: string) => text.normalize("NFKC").toLowerCase().replaceAll("\u2019", "'");

/**
 * The words that any of the texts uses, as the creator typed them. A word
 * counts only as a whole word, and a phrase with any spacing between its parts.
 * Scripts without spaces match inside the text.
 */
export function usedWords(words: readonly string[], texts: readonly string[]): string[] {
  const read = texts.map(plain);
  return words.filter(word => {
    const parts = plain(word).split(/\s+/).filter(Boolean);
    if (parts.length === 0) return false;
    const starts = (part: string) => UNSPACED.test([...part][0]!), ends = (part: string) => UNSPACED.test([...part].at(-1)!);
    const pattern = (starts(parts[0]!) ? "" : `(?<!${LETTER})`) +
      parts.map((part, i) => (i === 0 ? "" : starts(part) || ends(parts[i - 1]!) ? "\\s*" : "\\s+") + escape(part)).join("") +
      (ends(parts.at(-1)!) ? "" : `(?!${LETTER})`);
    const match = new RegExp(pattern, "u");
    return read.some(text => match.test(text));
  });
}
