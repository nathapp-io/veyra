import type { Network, ReadyCheck, ReadyMedia, ReadyResult } from "@veyra/contracts";
import { hashtags, mentions, NETWORKS } from "./caption-limits";
import { versionFacts } from "./versions";

const check = (name: ReadyCheck["check"], result: ReadyResult, text: string): ReadyCheck => ({ check: name, result, text });
const list = (values: readonly string[]) => values.slice(0, 5).join(", ") + (values.length > 5 ? ` and ${values.length - 5} more` : "");

/** What a network documents. Only Instagram's limits are certain enough to block. */
export function limitChecks(network: Network, text: string): ReadyCheck[] {
  const { name, max, size } = NETWORKS[network], used = size(text);
  const found = [max === null ? check("length", "fine", `${used} characters.`)
    : used > max ? check("length", network === "instagram" ? "fix" : "look",
      `${used} of ${max} characters. Too long for ${name}${network === "x" ? ", unless this account may post more" : ""}.`)
    : check("length", "fine", `${used} of ${max} characters.`)];
  if (network !== "instagram") return found;
  const tags = hashtags(text), names = mentions(text);
  found.push(tags > 30 ? check("hashtags", "fix", `${tags} hashtags. Instagram allows 30.`)
    : tags > 5 ? check("hashtags", "look", `${tags} hashtags. Instagram may allow only 5.`) : check("hashtags", "fine", `${tags} hashtags.`));
  found.push(names > 20 ? check("mentions", "fix", `${names} mentions. Instagram allows 20.`) : check("mentions", "fine", `${names} mentions.`));
  return found;
}

const MARKDOWN: [RegExp, string][] = [
  [/\*\*(?=\S)(?:[^*\n]|\*(?!\*))+\*\*/u, "**"], [/(?<![\p{L}\p{N}_])__(?=\S)[^_\n]+__(?![\p{L}\p{N}_])/u, "__"], [/^#{1,6}[ \t]+\S/mu, "#"],
  [/\[[^[\]\n]+\]\([^()\n]+\)/u, "[text](link)"], [/`[^`\n]+`/u, "`"],
];
const PLACEHOLDER = /(?<![\p{L}\p{N}_#@])(?:TODO|TBD|FIXME)(?![\p{L}\p{N}_])|lorem ipsum|\{\{[^{}\n]*\}\}|\[(?:your |insert |add )?(?:link|url|name|date|price|time|place|photo|text|handle)(?: here)?\](?!\()/giu;
/** Signs of an unfinished caption. TODO counts in capitals only, because todo is a word in other languages. */
export function leftoverCheck(text: string): ReadyCheck {
  const signs = MARKDOWN.flatMap(([form, sign]) => form.test(text) ? [sign] : []);
  const gaps = [...new Set((text.match(PLACEHOLDER) ?? []).filter(gap => !/^[a-z]+$/i.test(gap) || gap === gap.toUpperCase()))];
  if (!signs.length && !gaps.length) return check("leftovers", "fine", "No leftover signs or placeholders.");
  return check("leftovers", "look", [signs.length ? `These signs show as characters: ${list(signs)}.` : "", gaps.length ? `Still to fill in: ${list(gaps)}.` : ""].filter(Boolean).join(" "));
}
/** Numbers and links that the approved text does not have. */
export function factCheck(source: string, text: string): ReadyCheck {
  const { numbers, links } = versionFacts(source, text), found = [...numbers, ...links];
  return found.length ? check("facts", "look", `Not in the approved source: ${list(found)}.`) : check("facts", "fine", "Numbers and links match the approved source.");
}
export function avoidedCheck(used: readonly string[]): ReadyCheck {
  return used.length ? check("avoided", "look", `Words this brand avoids: ${list(used)}.`) : check("avoided", "fine", "No words this brand avoids.");
}

const comparable = (text: string) => text.normalize("NFKC").toLowerCase().replace(/https?:\/\/\S+|www\.\S+/gu, "").replace(/[^\p{L}\p{N}]/gu, "");
/** One text, prepared once and compared often, by the measure that guards X posts. */
export interface Comparable { plain: string; grams: Set<number>; bits: Uint32Array }
const WORDS = 512;
export function prepare(text: string): Comparable {
  const plain = comparable(text), chars = Array.from(plain, char => char.codePointAt(0)!);
  const grams = new Set<number>(), bits = new Uint32Array(WORDS);
  for (let i = 2; i < chars.length; i++) {
    // A hash of three characters. Two that meet by chance cannot move a hint.
    let gram = Math.imul(Math.imul(chars[i - 2]!, 0x9e3779b1) ^ chars[i - 1]!, 0x85ebca6b) ^ chars[i]!;
    gram = Math.imul(gram ^ (gram >>> 15), 0xc2b2ae35) >>> 0;
    grams.add(gram);
    bits[(gram >>> 5) % WORDS]! |= 1 << (gram & 31);
  }
  return { plain, grams, bits };
}
function count(bits: number) {
  bits -= (bits >>> 1) & 0x55555555;
  bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
  return Math.imul((bits + (bits >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}
export function alike(a: Comparable, b: Comparable): boolean {
  if (a.plain === b.plain) return a.plain !== "";
  const [small, large] = a.grams.size < b.grams.size ? [a, b] : [b, a], { size } = small.grams;
  if (size === 0) return false;
  let spare = size - 0.8 * size;
  // Every bit that only the smaller text has is at least one part the other lacks.
  for (let i = 0, missing = 0; i < WORDS; i++) if ((missing += count(small.bits[i]! & ~large.bits[i]!)) > spare) return false;
  for (const gram of small.grams) if (!large.grams.has(gram) && --spare < 0) return false;
  return true;
}
export function repeatCheck(count: number): ReadyCheck {
  return count ? check("repeats", "look", count === 1 ? "Another post within 90 days says nearly the same." : `${count} other posts within 90 days say nearly the same.`)
    : check("repeats", "fine", "No similar post within 90 days.");
}

const words = (text: string) => text.normalize("NFKC").toLowerCase().replaceAll("\u2019", "'").match(/\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}'])+/gu) ?? [];
/** The spoken text of a WebVTT file. */
function cueText(vtt: string): string {
  return vtt.replaceAll("\r", "").split(/\n{2,}/).flatMap(block => {
    const lines = block.split("\n"), at = lines.findIndex(line => line.includes(" --> "));
    return at < 0 ? [] : [lines.slice(at + 1).join(" ").replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")];
  }).join(" ");
}
/** Words of the script that its captions lack, counted, so one that is said twice is shown twice. */
export function missingWords(lines: readonly string[], vtt: string): string[] {
  const shown = new Map<string, number>();
  for (const word of words(cueText(vtt))) shown.set(word, (shown.get(word) ?? 0) + 1);
  return lines.flatMap(words).filter(word => {
    const left = shown.get(word) ?? 0;
    if (left) shown.set(word, left - 1);
    return !left;
  });
}
/** A shortened video keeps the cues inside it, so complete captions stay complete. */
export function captionCheck(lines: readonly string[] | null, vtt: string | null, shortened: boolean): ReadyCheck {
  if (vtt === null) return check("captions", "look", "This video has no captions.");
  if (!lines) return check("captions", "unknown", "The script has no scenes to compare the captions with.");
  const missing = [...new Set(missingWords(lines, vtt))];
  if (!missing.length) return check("captions", "fine", "The captions hold every word of the script.");
  return shortened ? check("captions", "unknown", "Words are missing from the full captions. Whether this shorter cut needs them could not be checked.")
    : check("captions", "look", `The captions lack words of the script: ${list(missing)}.`);
}

export function labelCheck({ label, origin }: Pick<ReadyMedia, "label" | "origin">): ReadyCheck {
  if (label === "on") return check("label", "fine", "Labeled as made with AI.");
  if (label === "undecided") return check("label", "look", "Was this media made with AI? Veyra cannot tell.");
  return origin === "made" ? check("label", "look", "The AI label is off, and Veyra made the voice or a scene.") : check("label", "fine", "No AI label.");
}
export function descriptionCheck(alt: string | null | undefined): ReadyCheck {
  return alt === undefined ? check("description", "look", "The image has no description.")
    : check("description", "fine", alt === null ? "No description needed." : "The image has a description.");
}
export { check as readyCheck };
