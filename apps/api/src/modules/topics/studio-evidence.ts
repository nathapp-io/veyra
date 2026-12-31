import type { Claim, Research, StudioCitation, StudioOutput, StudioQuote } from "@veyra/contracts";
import { studioLatestCandidate, type StudioRun } from "./studio-store";

const MAX_CLAIM = 1000;
const OUTPUTS: StudioOutput[] = ["Brief", "Post", "Video"];
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const size = (text: string) => [...text].length;

/** The link forms Research accepts. Anything else is a written citation. */
export function sourceKind(value: string): "url" | "citation" {
  if (!/^https?:\/\/[^/?#@\\]+(?:[/?#]|$)/i.test(value) || /\s|\\/u.test(value)) return "citation";
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? "url" : "citation";
  } catch {
    return "citation";
  }
}
/** The lengths the Research forms allow. */
const fits = (quote: string, citation: string) => size(quote) <= MAX_CLAIM && size(citation) <= (sourceKind(citation) === "url" ? 2048 : 1000);

/**
 * The claim that decides about one cited quote. A quote bound to a claim is
 * never covered by another. Otherwise claims of the same source decide: first
 * those with exactly these words, then those that contain them. A dispute comes
 * before a verified twin, because the creator has to settle it first.
 */
function covering(cited: StudioCitation, quote: string, { sources, claims }: Research): Claim | undefined {
  if (cited.claimId !== null) return claims.find(({ id }) => same(id, cited.claimId!));
  const from = new Set(sources.filter(({ value }) => value === cited.citation).map(({ id }) => id));
  const holding = claims.filter(claim => from.has(claim.sourceId) && claim.text.includes(quote));
  const exact = holding.filter(claim => claim.text === quote);
  const deciding = exact.length ? exact : holding;
  return (["disputed", "verified", "open"] as const).map(status => deciding.find(claim => claim.status === status)).find(Boolean);
}

/** Every draft that rests on a quote. The Brief carries them all. */
const carries = ({ usedBy }: StudioQuote) => usedBy.includes("Brief") ? OUTPUTS : usedBy;

/**
 * Everything the current drafts cite, once each, in the order the drafts cite
 * it. `held` names the claims of the current brief in lower case.
 */
export function citedQuotes(run: Pick<StudioRun, "candidates" | "steps">, research: Research, held: ReadonlySet<string> = new Set()): StudioQuote[] {
  const found = new Map<string, StudioQuote>();
  for (const output of OUTPUTS) {
    for (const cited of studioLatestCandidate(run as StudioRun, output)?.citations ?? []) {
      const quote = cited.quote.trim();
      const claim = covering(cited, quote, research);
      const text = claim?.text ?? quote;
      const key = claim ? "claim " + claim.id.toLowerCase() : JSON.stringify([cited.citation, quote]);
      const seen = found.get(key);
      if (seen) {
        if (!seen.usedBy.includes(output)) seen.usedBy.push(output);
        continue;
      }
      found.set(key, {
        claimId: claim?.id ?? null, citation: cited.citation, title: cited.title, quote: text, usedBy: [output],
        state: claim?.status ?? (fits(text, cited.citation) ? "new" : "long"),
        newSource: !claim && !research.sources.some(({ value }) => value === cited.citation),
        inBrief: !!claim && held.has(claim.id.toLowerCase()),
      });
    }
  }
  const all = [...found.values()];
  // A new quote inside a longer new one of the same source is proven by it. It
  // stays apart when the longer one would hold back a draft that does not use it.
  const cover = (item: StudioQuote) => item.state !== "new" ? undefined : all
    .filter(other => other !== item && other.state === "new" && other.citation === item.citation && other.quote.includes(item.quote) &&
      carries(item).every(output => carries(other).includes(output)))
    .sort((a, b) => b.quote.length - a.quote.length)[0];
  const covers = new Map(all.map(item => [item, cover(item)]));
  for (const [item, by] of covers) if (by) by.usedBy = OUTPUTS.filter(output => by.usedBy.includes(output) || item.usedBy.includes(output));
  return all.filter(item => !covers.get(item));
}
