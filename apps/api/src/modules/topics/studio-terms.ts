/** Words that say nothing about a topic, so sharing them never makes a source relevant. */
export const COMMON = new Set(("a an the this that these those it its i me my we us our you your they them their he she his her who whom whose which what when where why how " +
  "is are was were be been being am do does did done can could will would shall should may might must have has had " +
  "and or but nor so if as than then of in on at by for from with without into onto to up out off over under about between vs versus " +
  "not no yes more most less least much many some any all each every one two really actually still just only also too very " +
  "compare difference differences different need needs needed mean means use used using get gets make makes").split(" "));
/** Scripts that write without spaces keep matching inside the text. */
export const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}\p{sc=Hangul}]/u;
/** One form for "zip", "zips", "zipped" and "zipping". English endings only; it only has to be the same for both sides. */
export function stem(word: string): string {
  if (!/^[a-z]{4,}$/.test(word)) return word;
  const single = word.replace(/(?<=s|x|z|ch|sh)es$|(?<![siu])s$/, "");
  const base = single.replace(/(?<=[aeiouy].*)(?:ing|ed)$/, "").replace(/([^aeiou])\1$/, "$1").replace(/(?:ie|y)$/, "i").replace(/e$/, "");
  return base.length >= 3 ? base : single;
}
/** Contractions and possessives say nothing by themselves: "what's" is "what", and "don't" is dropped. */
export const terms = (text: string): string[] => text.toLowerCase().replace(/\p{L}+n['’]t\b/gu, " ").replace(/['’](?:s|re|ve|ll|d|m)\b/g, " ")
  .match(/[\p{L}\p{N}]+/gu) ?? [];
