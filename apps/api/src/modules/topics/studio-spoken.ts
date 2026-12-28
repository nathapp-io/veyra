/** Names the local voice slurs, or spells out although people say them as a word. */
const NAMES: ReadonlyMap<string, string> = new Map([
  ["VLLM", "V L L M"],
  ["vLLM", "V L L M"],
  ["RAM", "ram"], ["ROM", "rom"], ["SIM", "sim"], ["eSIM", "e sim"], ["PIN", "pin"], ["LAN", "lan"], ["WAN", "wan"],
]);
const NAME = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${[...NAMES.keys()].join("|")})(?=s?(?![\\p{L}\\p{N}_]))`, "gu");
/** A whole dollar amount. Ranges and short forms such as $20-30 or $1.5M stay as written. */
const PRICE = /(?<![\p{L}\p{N}_])(an?\s+)?\$(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(\s+(?:thousand|million|billion|trillion))?(?![.,]?\d|[\p{L}_]|\s*[-–—]\s*\d|\s+(?:thousand|million|billion|trillion))/giu;

/** The space before an "and" that has no pause yet. */
const JOINED = /(?<=[\p{L}\p{N}%"”’)])(\s+)(?=and\s)/giu;

/** The end of a word that has no pause after it yet. */
const UNPAUSED = /[\p{L}\p{N}%"”’)]$/u;

const units = (count: string, unit: string) => `${count} ${unit}${count === "1" ? "" : "s"}`;

function price(_match: string, article = "", whole: string, decimals = "", scale = ""): string {
  if (/^\.\d\d$/.test(decimals) && !scale) {
    const cents = String(Number(decimals.slice(1)));
    if (cents !== "0") {
      return article + (whole === "0" ? "" : `${units(whole, "dollar")} and `) + units(cents, "cent");
    }
    decimals = "";
  }
  const amount = whole + decimals + scale;
  // "a $20 plan" is said "a 20 dollar plan".
  return article + (article ? `${amount} dollar` : units(amount, "dollar"));
}

/**
 * The narration text for one scene: what the voice reads, never what is shown.
 * Kokoro says "$20" as "dollar twenty", runs "VLLM" into "the LLM"
 * and spells out "RAM". Captions and speech checking keep the original line. Other currencies stay as written. A clear retake pauses before
 * each "and", which the voice otherwise runs into "in" or "an". A number instead
 * pauses only before the word at that position, counted from zero.
 */
export function studioSpokenLine(line: string, clear: boolean | number = false): string {
  const say = (text: string) => text.replace(NAME, name => NAMES.get(name)!).replace(PRICE, price);
  if (typeof clear !== "number") return say(clear ? line.replace(JOINED, ",$1") : line);
  const before = [...line.matchAll(/\S+/gu)][clear - 1];
  const plain = say(line);
  if (!before || !UNPAUSED.test(before[0])) return plain;
  const end = before.index + before[0].length;
  const paused = say(`${line.slice(0, end)},${line.slice(end)}`);
  // A pause inside a price such as "$20 million" would change the words said.
  const words = (text: string) => text.replaceAll(",", "");
  return words(paused) === words(plain) ? paused : plain;
}
