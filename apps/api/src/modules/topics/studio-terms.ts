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

/** Everyday words that carry no checkable fact, so the hint stays short enough to read. */
export const PLAIN = new Set(("imagine picture say said suppose someone somebody anyone everyone people person friend you're want try ask wonder know think see look watch take give go went come put " +
  "keep let like seem become turn change start begin stop end finish happen work help show tell call open close send move add leave stay hold bring follow use " +
  "new old same own other another good bad big small large little long short high low fast slow quick easy hard simple full empty whole real right wrong clear sure able ready " +
  "smaller smallest bigger biggest larger largest longer shorter faster slower better best worse worst easier harder " +
  "barely hardly almost nearly already again once twice soon later early late often always never usually mostly simply quickly easily exactly directly instead together away back down " +
  "example situation case thing kind type part way time moment day today year place lot bit number result question answer reason problem idea point " +
  "now here there after before while because until since during through across around against along behind inside outside near next last " +
  "three four five third fourth nothing something anything everything itself themselves else rather quite enough unless although though despite whether yet ever anyway even such " +
  "typically generally unusually especially finally remember forget expect apply cost lose lost win find found remain rest left pass hit deal trying doing going goes guess spot " +
  "produce accept continue arrive handle cover specify describe talk written read side both alike identical single natural everyday takeaway exception version line list").split(" ").map(stem));

/** Words of a text that no source has, each once, as first written. Unspaced scripts arrive as whole clauses and are skipped. */
export function missingWords(text: string, known: ReadonlyMap<string, string>): string[] {
  const missing = new Map<string, string>();
  for (const word of terms(text)) {
    const root = stem(word);
    if (!COMMON.has(word) && !PLAIN.has(root) && !UNSPACED.test(word) && !known.has(root) && !missing.has(root)) missing.set(root, word);
  }
  return [...missing.values()];
}

/** The source word this one is a single slip away from: one letter wrong, missing, added or swapped with the next. */
export function nearMiss(word: string, sources: Iterable<string>): string | null {
  if (!/^[\p{L}]{3,}$/u.test(word)) return null;
  for (const source of sources) {
    if (!/^[\p{L}]{3,}$/u.test(source) || COMMON.has(source) || Math.abs(source.length - word.length) > 1) continue;
    let start = 0; while (start < word.length && word[start] === source[start]) start++;
    // Only the first letter differing usually means another word: "file" and "tile".
    if (start === 0) continue;
    const a = word.slice(start), b = source.slice(start);
    // Another form of the same word, such as "wider" or "shrank", is no slip.
    if (a.length !== b.length && /^[a-z]$/.test(a + b)) continue;
    if (/^[aeiou]$/.test(a[0] ?? "") && /^[aeiou]$/.test(b[0] ?? "") && a.slice(1) === b.slice(1)) continue;
    if (a.slice(1) === b.slice(1) || a.slice(1) === b || a === b.slice(1) || (a[0] === b[1] && a[1] === b[0] && a.slice(2) === b.slice(2))) return source;
  }
  return null;
}

const plainText = (text: string): string => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");

/**
 * Whether one passage tells an example the creator turned down. Only words that
 * belong to that example count: never those of `shared`, the title, the accepted
 * example and any text the copy has to repeat. An example with too few words of
 * its own, or in a script without spaces, is matched as a whole instead.
 */
export function retellsRejected(passage: string, rejected: readonly string[], shared: readonly string[]): boolean {
  const said = new Set(terms(passage).map(stem));
  const common = new Set(shared.flatMap(terms).map(stem));
  return rejected.some(example => {
    const own = [...new Set(terms(example).filter(word => !COMMON.has(word)).map(stem))].filter(root => !PLAIN.has(root) && !common.has(root));
    if (own.length < 2 || UNSPACED.test(example)) return plainText(example).length > 2 && plainText(passage).includes(plainText(example));
    return own.filter(root => said.has(root)).length >= Math.max(2, Math.ceil(own.length * 0.3));
  });
}
