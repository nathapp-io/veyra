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
  if (!/^[a-z]{3,}$/.test(word)) return word;
  const single = word.replace(/(?<=s|x|z|ch|sh)es$|(?<![siu])s$/, "");
  const base = single.replace(/(?<=[aeiouy].*)(?:ing|ed)$/, "").replace(/([^aeiou])\1$/, "$1").replace(/(?:ie|y)$/, "i").replace(/e$/, "");
  return [base, single].find(form => form.length >= 3) ?? word;
}
/** Contractions and possessives say nothing by themselves: "what's" is "what", and "don't" is dropped. */
export const terms = (text: string): string[] => text.toLowerCase().replace(/\p{L}+n['’]t\b/gu, " ").replace(/['’](?:s|re|ve|ll|d|m)\b/g, " ")
  // "50 MB" and "50MB" are one size.
  .replace(/(\d)\s+(?=[kmgt]b\b)/g, "$1").match(/[\p{L}\p{N}]+/gu) ?? [];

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

/** Words that two or more sources use: they explain the topic, so no single example owns them. */
export function topicWords(sources: readonly string[]): string {
  const seen = new Map<string, number>();
  for (const source of sources) for (const word of new Set(terms(source))) seen.set(word, (seen.get(word) ?? 0) + 1);
  const roots = new Map<string, number>();
  for (const [word, count] of seen) roots.set(stem(word), (roots.get(stem(word)) ?? 0) + count);
  return [...seen.keys()].filter(word => roots.get(stem(word))! > 1).join(" ");
}

/**
 * Whether a passage is about something the creator turned down. `rejected`
 * names each thing, usually in a few words, and half of its own words are
 * enough. With a single one the whole phrase has to appear, and a name made
 * only of `shared` words is the topic itself, so it never matches. `shared` is
 * the title, the accepted example, topicWords and any text the copy must repeat.
 */
export function mentionsRejected(passage: string, rejected: readonly string[], shared: readonly string[]): boolean {
  const roots = (text: string) => terms(text).filter(word => !COMMON.has(word)).map(stem);
  const spoken = roots(passage);
  const said = new Set(spoken);
  const common = new Set(shared.flatMap(terms).map(stem));
  return rejected.some(subject => {
    if (UNSPACED.test(subject)) return plainText(subject).length > 1 && plainText(passage).includes(plainText(subject));
    const phrase = roots(subject);
    const own = [...new Set(phrase)].filter(root => !PLAIN.has(root) && !common.has(root));
    if (own.length === 0) return false;
    if (own.length === 1) return spoken.some((_, at) => phrase.every((root, offset) => spoken[at + offset] === root));
    // A brief that never named its subject is remembered by its whole text, which needs a smaller share.
    return own.filter(root => said.has(root)).length >= Math.max(2, Math.ceil(own.length * (own.length > 6 ? 0.3 : 0.5)));
  });
}

/** Whether two short names share a telling word, so asking for one must not leave the other refused. */
export function overlaps(a: string, b: string): boolean {
  if (UNSPACED.test(a + b)) return plainText(a).includes(plainText(b)) || plainText(b).includes(plainText(a));
  const own = (text: string) => terms(text).filter(word => !COMMON.has(word)).map(stem).filter(root => !PLAIN.has(root));
  const first = new Set(own(a));
  return plainText(a) === plainText(b) || own(b).some(root => first.has(root));
}

/** The longest stretch of at least `least` words that a later passage repeats, as the later one writes it. One per later passage. */
export function repeatedStretches(passages: readonly string[], least = 7): string[] {
  const split = passages.map(text => [...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu)].map(match => ({ word: match[0].toLowerCase(), start: match.index, end: match.index + match[0].length })));
  const found: string[] = [];
  split.forEach((later, at) => {
    let best = { from: 0, length: 0 };
    for (const earlier of split.slice(0, at)) {
      // One row of the usual longest-common-run table is enough.
      let row = Array.from({ length: earlier.length + 1 }, () => 0);
      for (let i = 0; i < later.length; i++) {
        const next = Array.from({ length: earlier.length + 1 }, () => 0);
        for (let j = 0; j < earlier.length; j++) {
          if (later[i]!.word !== earlier[j]!.word) continue;
          next[j + 1] = row[j]! + 1;
          if (next[j + 1]! > best.length) best = { from: i - row[j]!, length: next[j + 1]! };
        }
        row = next;
      }
    }
    if (best.length >= least) found.push(passages[at]!.slice(later[best.from]!.start, later[best.from + best.length - 1]!.end));
  });
  return found;
}

/**
 * Compared items a text never names, by any word that belongs to that item
 * alone: "batteries" names "Battery". Items that differ only in case, such as
 * VLLM and vLLM, or only in signs, such as C++ and C#, must appear as written.
 */
export function unmentioned(items: readonly string[], text: string): string[] {
  const said = new Set(terms(text).map(stem));
  const roots = items.map(item => [...new Set(terms(item).filter(word => !COMMON.has(word)).map(stem))]);
  return items.filter((item, at) => {
    if (UNSPACED.test(item)) return !plainText(text).includes(plainText(item));
    const twin = items.some((other, i) => i !== at && other.toLowerCase() === item.toLowerCase());
    const own = roots[at]!.filter(root => !roots.some((others, i) => i !== at && others.includes(root)));
    if (!twin && own.length > 0) return !own.some(root => said.has(root));
    const name = item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return !new RegExp(`(?<![\\p{L}\\p{N}])${name}(?:s|es)?(?![\\p{L}\\p{N}])`, twin ? "u" : "iu").test(text);
  });
}

/**
 * Whether one passage tells the example the creator approved. Its own words are
 * those of `subject` that neither the title nor everyday language explains, and
 * most of them have to stand together in one passage. An example without any
 * words of its own cannot be judged, so it counts as told.
 */
export function tellsExample(passages: readonly string[], subject: string, title: string): boolean {
  if (UNSPACED.test(subject)) return true;
  const roots = (text: string) => terms(text).filter(word => !COMMON.has(word)).map(stem).filter(root => !PLAIN.has(root));
  const known = new Set(roots(title));
  const own = [...new Set(roots(subject))].filter(root => !known.has(root));
  if (own.length === 0) return true;
  const need = Math.max(1, Math.ceil(own.length * 0.6));
  return passages.some(passage => {
    const said = new Set(roots(passage));
    return own.filter(root => said.has(root)).length >= need;
  });
}
