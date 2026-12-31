import { UNSPACED } from "../topics/studio-terms";

const LETTER = "[\\p{L}\\p{M}\\p{N}]";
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
    const parts = plain(word).split(/\s+/).filter(Boolean).map(part => part.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&"));
    if (parts.length === 0) return false;
    const pattern = UNSPACED.test(word) ? parts.join("\\s*") : `(?<!${LETTER})${parts.join("\\s+")}(?!${LETTER})`;
    const match = new RegExp(pattern, "u");
    return read.some(text => match.test(text));
  });
}
